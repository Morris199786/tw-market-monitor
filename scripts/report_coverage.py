"""Extract only Taiwan issuer codes from the body of shared research reports."""
import hashlib
import json
import re
import unicodedata
from pathlib import Path

# Only standalone section headings end a report. Front pages often refer to
# disclosures on the last page, well before the actual coverage tables.
END = re.compile(
    r'^[ \t\f]*(?:(?:Disclosure (?:Appendix|Section|of Interests)|Appendix A-1|'
    r'Analyst Certifications?(?: and Disclosures)?|(?:Important|Required) Disclosures|'
    r'Important Notices?|Disclaimer|分析師聲明|投資評等說明|重要聲明|Companies Mentioned)'
    r'[:：]?[ \t\r]*$|免責聲明(?:[ \t]+|\r?$)|本報告僅提供相關部門)', re.M | re.I)
EXCHANGE = re.compile(r'(?<![a-z0-9.,])(\d{4})(?:\.|[ \t]+)(?:two?|tt)(?![a-z0-9])', re.I)
INDUSTRY = re.compile(
    r'產業|專家座談|多檔聚合|供應鏈|月報|週報|晨會|'
    r'\b(?:industry|sector|monthly|weekly|outlook|tracker|radar)\b', re.I)
SHARED = {'sector', 'theme', 'industry', 'multi', 'multi_company', 'composite'}


def read(path, default):
    return json.loads(path.read_text(encoding='utf8')) if path.is_file() else default


class Coverage:
    def __init__(self, registry):
        self.codes = set(registry)
        self.names = {code: entry.get('name', '').replace('臺', '台') for code, entry in registry.items()}

    def extract(self, text):
        body = unicodedata.normalize('NFKC', END.split(text or '', 1)[0]).replace('臺', '台')
        codes = self.codes.intersection(EXCHANGE.findall(body))
        # Require an issuer next to parenthesized numbers. This also protects
        # against ordinary words such as 數字 and accounting negatives.
        for match in re.finditer(r'\(\s*(\d{4})\s*\)', body):
            name = self.names.get(match[1])
            if name and body[max(0, match.start()-len(name)-4):match.start()].rstrip().endswith(name):
                codes.add(match[1])
        return sorted(codes)


def index_business(rows, records, data):
    """Only identifiers leave the private PDF cache. Never copy PDF text."""
    coverage = Coverage(read(data / 'report_company_registry.json', {}))
    analyses = {a['id']: a for a in read(data / 'business_reports_ai.json', {}).get('items', [])
                if a.get('status') == 'ready'}
    for row in rows:
        record = records.get(row['id'])
        if not record or not row.get('source_fingerprint') or record.get('source_fingerprint') != row['source_fingerprint']:
            continue
        ai = analyses.get(row['id'], {})
        kind = ai.get('report_type') if ai.get('source_fingerprint') == row['source_fingerprint'] else None
        multi = '、' in row.get('ticker', '')
        industry = kind in ('sector', 'theme', 'industry') or (
            not kind and not row.get('ticker') and not row.get('company') and
            bool(INDUSTRY.search(row.get('title', ''))))
        if kind == 'company' or not (multi or industry or kind in SHARED):
            continue
        if industry:
            row['industry_report'] = True
        codes = coverage.extract(record.get('full_text'))
        if codes:
            row['covered_tickers'] = codes


def index_public(data, output, write):
    """Attach coverage to the existing Pages payloads, without serving the inbox."""
    coverage = Coverage(read(data / 'report_company_registry.json', {}))
    if not coverage.codes:
        return
    reports = read(data / 'reports.json', {})
    sources = {r.get('drive_file_id'): r for r in read(data / 'report_inbox.json', {}).get('items', [])}
    for report in reports.get('items', []):
        if report.get('report_type') not in SHARED:
            continue
        source = sources.get(report.get('source_file_id'))
        text = (source or {}).get('text') or ''
        if text and hashlib.sha256(text.encode()).hexdigest() == report.get('source_text_hash'):
            codes = coverage.extract(text)
            if codes:
                report['covered_tickers'] = codes
    if reports.get('items'):
        write(output / 'reports.json', reports)

    # Only multi-stock / industry memos need original-body lookup. Use each
    # content-addressed shard once at build time; mobile queries need no shards.
    meta = read(data / 'research_meta.json', [])
    shared = {}
    for row in meta:
        if row.get('source_kind') != 'line' or row.get('market') != 'TW':
            continue
        if (row.get('is_multi_company') or row.get('category') == '產業研究' or
                re.search('[,、;；]', row.get('ticker', '')) or INDUSTRY.search(row.get('company', ''))):
            shared.setdefault(row['file'], {})[row['id']] = row
    for file, rows in shared.items():
        if Path(file).name != file:
            continue
        for entry in read(data / 'research_shards' / file, {}).get('items', []):
            row = rows.get(entry.get('id'))
            if row is None:
                continue
            text = '\n'.join(str(entry.get(k) or '') for k in ('full_text','full_text_2','full_text_3'))
            codes = coverage.extract(text)
            if codes:
                row['covered_tickers'] = codes
    if shared:
        write(output / 'research_meta.json', meta)
