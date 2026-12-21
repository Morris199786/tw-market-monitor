from report_digest import send_digest
from sources import *
from eps_news_backup import current_items, sanitize_news_margin, verified_margin, invalid_quarterly_news
from mops_board_schedule import fetch_board_schedule
from quarterly_earnings_extensions import cumulative_period, cumulative_table, narrative_metrics, scheduled_news
from eps_news_backup import parse_article
import os, re, html, math, unicodedata, time
from html.parser import HTMLParser
from urllib.parse import urlencode, parse_qs, urlsplit
from datetime import datetime, timedelta
from pathlib import Path

SOURCE_ERRORS = []

VERSION = "2026-11-09-official-ytd-margin-recovery"
QUARTER_LOOKUP_VERSION = "2026-11-09-v3"
DATA = ROOT / "data"
OUT = DATA / "quarterly_earnings.json"
SENT = DATA / "quarterly_earnings_sent.json"
HISTORY = DATA / "quarterly_earnings_history.json"

TWSE_NEWS = f"{TWSE}/opendata/t187ap04_L"
TPEX_NEWS = f"{TPEX}/mopsfin_t187ap04_O"
TWSE_IS = f"{TWSE}/opendata/t187ap06_L_ci"
TPEX_IS = f"{TPEX}/mopsfin_t187ap06_O_ci"

def clean(v):
    return re.sub(r"\s+", " ", html.unescape(str(v or ""))).strip()

def num(v):
    if v is None:
        return None
    s = unicodedata.normalize("NFKC", clean(v)).replace(",", "").replace("−", "-").replace("－", "-")
    if s in ("", "-", "--", "N/A", "nan", "None"):
        return None
    if re.fullmatch(r"[（(]\s*[\d,.]+\s*[）)]", s): s = "-" + s[1:-1].strip()
    try:
        result=float(s)
        return result if math.isfinite(result) else None
    except Exception:
        return None

def roc_date(v):
    s = clean(v)
    m = re.search(r"(?:(20\d{2})|(\d{2,3}))[/-]?(\d{2})[/-]?(\d{2})", s)
    if not m:
        return ""
    y = int(m.group(1) or m.group(2))
    if y < 1911:
        y += 1911
    return f"{y:04d}-{int(m.group(3)):02d}-{int(m.group(4)):02d}"

def period_from_text(s, fallback_date=""):
    s = clean(s).replace("年度第", "年第")
    # MOPS sometimes spells ROC years digit by digit: 一一五年第三季.
    digits = {'零':'0', '〇':'0', '○':'0', '一':'1', '二':'2', '三':'3',
              '四':'4', '五':'5', '六':'6', '七':'7', '八':'8', '九':'9'}
    def convert_roc_year(m):
        raw = m.group(1)
        if len(raw) not in (2, 3, 4):
            return m.group(0)
        value = int(''.join(digits[ch] for ch in raw))
        if len(raw) == 4 and not 2000 <= value <= 2099:
            return m.group(0)
        if len(raw) in (2, 3) and not 1 <= value <= 199:
            return m.group(0)
        return str(value) + '年'
    s = re.sub(r'([零〇○一二三四五六七八九]{2,4})\s*年', convert_roc_year, s)
    patterns = [
        r"(?:(20\d{2})|(\d{2,3}))\s*年?\s*第?\s*([1-4一二三四])\s*季",
        r"(?:(20\d{2})|(\d{2,3}))\s*Q\s*([1-4])",
    ]
    for pat in patterns:
        m = re.search(pat, s, re.I)
        if m:
            y = int(m.group(1) or m.group(2))
            if y < 1911:
                y += 1911
            qtxt = m.group(3)
            q = {"一": 1, "二": 2, "三": 3, "四": 4}.get(
                qtxt,
                int(qtxt) if qtxt.isdigit() else 0,
            )
            return f"{y}-Q{q}"

    extra_period = cumulative_period(s)
    if extra_period: return extra_period

    annual=re.search(r"(?:(20\d{2})|(\d{2,3}))\s*年(?:度)?(?:合併|個體|個別)?財務(?:報告|報表)", s)
    if annual:
        y=int(annual.group(1) or annual.group(2)); return f"{y+1911 if y<1911 else y}-Q4"
    half=re.search(r"(?:(20\d{2})|(\d{2,3}))\s*年(?:度)?上半年", s)
    if half:
        y=int(half.group(1) or half.group(2)); return f"{y+1911 if y<1911 else y}-Q2"

    m=re.search(r'(?<!\w)([1-4])Q\s*(20\d{2}|\d{2})(?!\w)',s,re.I)
    if m:
        year=int(m[2]); return f'{year+2000 if year<100 else year}-Q{m[1]}'
    return ""

def previous(p):
    y = int(p[:4])
    q = int(p[-1])
    return f"{y-1}-Q4" if q == 1 else f"{y}-Q{q-1}"

# This tab uses official technology industries UNION the user's heatmap members
# 36 is digital/cloud; 32 is cultural/creative, not a technology industry
EARNINGS_TECH_CODES = {"24", "25", "26", "27", "28", "29", "30", "31", "36"}
EARNINGS_TECH_NAMES = {"半導體", "電腦及週邊設備", "光電", "通信網路", "電子零組件", "電子通路", "資訊服務", "其他電子", "數位雲端", "電子商務"}

def select_earnings_universe(master, sectors):
    members = {str(row.get('ticker', '')).strip()
               for sec in sectors.get('sectors', []) for row in sec.get('stocks', [])}
    out = {}
    for ticker, meta in master.items():
        ticker = str(ticker).strip()
        if not isinstance(meta, dict) or meta.get('market') not in ('twse','tpex'):
            continue
        if not re.fullmatch(r'[1-9]\d{3}', ticker):
            continue
        industry = str(meta.get('industry') or '').strip()
        if industry.isdigit(): industry=industry.zfill(2)
        industry_name=industry.removesuffix('業')
        if ticker in members or industry in EARNINGS_TECH_CODES or industry_name in EARNINGS_TECH_NAMES:
            out[ticker] = clean(meta.get('name') or ticker)
    return out

def fetch_universe():
    # Cached official company metadata is retained if one market's API is unavailable
    cached=load_json(DATA/'master.json',{}).get('stocks',{})
    master=dict(cached) if isinstance(cached,dict) else {}
    try:
        fresh=fetch_master()
        if isinstance(fresh,dict):
            master.update({str(t):m for t,m in fresh.items() if isinstance(m,dict)})
    except Exception as exc:
        SOURCE_ERRORS.append('company_universe:'+type(exc).__name__)
    sectors=load_json(DATA/'sectors.json',{})
    if not isinstance(sectors.get('sectors'),list) or not sectors['sectors']:
        raise RuntimeError('heatmap sectors unavailable: refusing to publish an incomplete stock universe')
    for market in ('twse','tpex'):
        if not any(isinstance(m,dict) and m.get('market')==market for m in master.values()):
            raise RuntimeError('company universe unavailable: '+market)
    out=select_earnings_universe(master,sectors)
    if not out:
        raise RuntimeError('empty earnings universe: refusing to include all industries')
    return out

def rows_from_api(url):
    a = get_json(url, timeout=60)
    if isinstance(a, dict):
        a = next(
            (
                a[k]
                for k in ("data", "records", "result")
                if isinstance(a.get(k), list)
            ),
            [],
        )
    return a if isinstance(a, list) else []

def fetch_news():
    out = []

    for market, url in (
        ("twse", TWSE_NEWS),
        ("tpex", TPEX_NEWS),
    ):
        try:
            rows = rows_from_api(url)
        except Exception as e:
            print("news fail", market, type(e).__name__)
            SOURCE_ERRORS.append("news/"+market+":"+type(e).__name__)
            continue

        for r in rows:
            t = str(
                pick(
                    r,
                    ["公司代號", "證券代號", "股票代號"],
                    "",
                )
            ).strip()

            if not re.fullmatch(r"\d{4}", t):
                continue

            out.append(
                {
                    "ticker": t,
                    "market": market,
                    "name": clean(
                        pick(
                            r,
                            ["公司名稱", "證券名稱"],
                            "",
                        )
                    ),
                    "subject": clean(
                        pick(
                            r,
                            ["主旨", "Subject"],
                            "",
                        )
                    ),
                    "date": roc_date(
                        pick(
                            r,
                            ["發言日期", "公告日期", "Date"],
                            "",
                        )
                    ),
                    "time": clean(
                        pick(
                            r,
                            ["發言時間", "公告時間", "Time"],
                            "",
                        )
                    ),
                    "raw": r,
                }
            )

    return out

def extract_planned_date(subject, announce_date):
    s=re.sub(r"\s+", "", clean(subject))
    date_pattern=r"(?:(20\d{2})|(\d{2,3}))\s*[年/.-]\s*(\d{1,2})\s*[月/.-]\s*(\d{1,2})"
    # Only dates explicitly attached to the planned board meeting
    patterns=[r"(?:董事會(?:預計)?召開日期|董事會召集日期|預計(?:召開)?董事會日期)\s*[:：為]?\s*"+date_pattern,
              r"預計於\s*"+date_pattern+r"日?\s*(?:召開|提報|舉行)"]
    for pattern in patterns:
        m=re.search(pattern,s)
        if m:
            y=int(m.group(1) or m.group(2)); y=y+1911 if y<1911 else y
            try: return datetime(y,int(m.group(3)),int(m.group(4))).date().isoformat()
            except ValueError: return ""
    return ""

def is_preview_subject(s):
    s = re.sub(r"\s+", "", clean(s))
    if re.search(r"代.*子公司", s): return False
    if re.search(r"財務(?:報告|報表)",s) and re.search(r"董事會(?:預計)?召開日期|董事會召集日期",s): return True

    if not (
        "財務報告" in s
        or "財務報表" in s
    ):
        return False

    if any(
        k in s
        for k in (
            "通過",
            "決議",
            "提報董事會通過",
        )
    ):
        return False

    return any(
        k in s
        for k in (
            "董事會預計召開",
            "董事會召開日期",
            "董事會召集日期",
            "預計召開董事會",
            "預計提報董事會",
            "預計於",
        )
    )

def is_investor_invitation(subject):
    """Conference invitations/schedules are not quarterly earnings releases."""
    s = re.sub(r"\s+", "", clean(subject))
    return bool(re.search(
        r"受邀|應邀|邀請|參加|出席|舉辦|辦理|將於|預計|預告|召開|召集", s
    ))


def is_report_subject(s):
    s = re.sub(r"\s+", "", clean(s))
    if is_preview_subject(s) or is_investor_invitation(s) or re.search(
        r"代.*子公司|更正|重編|差異|預測|無法|未通過|會計政策", s
    ):
        return False
    formal = bool(re.search(r"財務(?:報告|報表)", s) and re.search(r"公告|通過|決議", s))
    quarterly = bool(
        period_from_text(s)
        and re.search(r"(?:合併)?(?:損益|財務業績|財務結果|營運結果|營運成果|財報|財務報告|財務報表)", s)
        and re.search(r"公告|公布|發布|揭露|自結|結算|通過|決議|說明會摘要|法說會摘要", s)
    )
    # Some official MOPS titles are noun-only, e.g. 6861's
    # "睿生光電115年第三季合併財務報告". Preserve the guards above
    # and accept only a dated, complete financial-report title, not an
    # invitation, filing deadline, correction, or a report-related notice.
    noun_only = bool(
        period_from_text(s)
        and re.search(r"(?:合併|個體|個別)?財務(?:報告|報表)[。.]?$", s)
        and not re.search(r"預定|預訂|擬|將提|將公布|將發布|通知|議程|審議|提案|草案|申報期限|延後|延期|延遲|未公布|未發布|未公告|未完成|補充|說明|查核|核閱|會計師", s)
    )
    preliminary_financial = bool(
        period_from_text(s)
        and re.search(r'(?:自結|自行結算)(?:合併)?財務資訊', s)
        and re.search(r'公告|公布|發布|通過|決議', s)
        and not re.search(r'預定|預訂|擬|將提|將公布|將發布|未公布|未發布|未公告|未完成|提案|草案', s)
    )
    return formal or quarterly or noun_only or preliminary_financial


def is_result_candidate(subject):
    if is_investor_invitation(subject):
        return False
    return is_report_subject(subject) or bool(re.search(
        r"(?:今日)?(?:法人說明會|法說會).*(?:摘要|結果|財務資訊)", clean(subject)
    ))


def is_quarterly_release(subject, text):
    if not is_result_candidate(subject):
        return False
    if is_report_subject(subject):
        return True
    return bool(period_from_text(text)) and bool(re.search(
        r"合併.*(?:財務|損益)|每股.*(?:盈餘|純益)|EPS", text, re.I
    ))


def valid_cached_earnings_report(x):
    """Drop stale false positives from persisted events on every update."""
    subject = x.get('subject', '')
    # IR PDF releases and news-backup results are independently verified sources.
    if x.get('release_type') == 'issuer_conference' or x.get('source') == 'news_backup':
        return True
    return not is_investor_invitation(subject)


def mops_parallel_quarter_metrics(text, period):
    """Extract explicit single-quarter figures from MOPS side-by-side Q/YTD tables.

    Require a same-year single-quarter AND cumulative column header in that
    order; never treat the YTD column as single-quarter figures.
    """
    flat = unicodedata.normalize('NFKC', html.unescape(str(text or '')))
    flat = re.sub(r'\s+', ' ', flat)
    year, q = int(period[:4]), int(period[-1])
    roc = year - 1911
    q_zh = '一二三四'[q-1]
    year_pat = rf'(?:{year}|{roc})'
    single = rf'{year_pat}\s*年(?:度)?\s*第?\s*(?:{q}|{q_zh})\s*季'
    cumulative = rf'{year_pat}\s*年(?:度)?\s*(?:前\s*(?:{q}|{q_zh})\s*季|1\s*[-~至/]\s*{3*q}\s*月)'
    first, last = 3*q-2, 3*q
    month_sep = r'(?:[-~至/]|月\s*至)'
    single_month = rf'{year_pat}\s*年(?:度)?\s*0?{first}\s*{month_sep}\s*0?{last}\s*月'
    cumulative_month = rf'{year_pat}\s*年(?:度)?\s*0?1\s*{month_sep}\s*0?{last}\s*月'
    header = re.search(r'(?:' + single + r'|' + single_month + r')\s+(?:' + cumulative + r'|' + cumulative_month + r')', flat)
    if not header:
        return {}
    # Only the table following the matched headers is eligible.
    body = flat[header.end():]
    # The announcement commonly includes dashed separator rows and units.
    number = r'([（(]?\s*[+-]?\d[\d,]*(?:\.\d+)?\s*[）)]?)'
    patterns = {
        'eps': r'(?:稅後\s*EPS|(?:合併)?(?:稅後\s*)?(?:基本)?每股(?:稅後)?(?:盈餘|純益|損益)(?:\s*\([^)]*\))?)',
        'revenue': r'(?:合併)?營業收入(?:淨額|合計)?',
        'gross': r'(?:合併)?營業毛利(?:淨額|合計)?(?:\s*\([^)]*\))?',
    }
    result = {}
    for key, label in patterns.items():
        # Keep the two financial columns on the same line/short row. A table
        # with additional prose or missing values must not be guessed.
        m = re.search(label + r'\s*[:：]?\s*' + number + r'\s*(?:元)?\s+' + number, body)
        if m:
            value = num(m.group(1))
            if value is not None:
                result[key] = value
    out = {}
    if 'eps' in result:
        out['eps'] = result['eps']
    if result.get('revenue', 0) > 0 and 'gross' in result:
        margin = result['gross'] / result['revenue'] * 100
        if -100 <= margin <= 100:
            out['gross_margin'] = margin
    return out


def explicit_quarter_gross_margin(text, period):
    """Read an explicitly reported *single-quarter* gross margin in MOPS tables.

    This is an additive fallback. It requires a matching period column header,
    refuses YTD-first tables, and never interprets an unlabeled percentage as
    gross margin. Both ROC/Gregorian years and 01月至09月-style dates work.
    """
    flat = unicodedata.normalize('NFKC', html.unescape(str(text or '')))
    flat = re.sub(r'\s+', ' ', flat).replace('～', '~').replace('－', '-')
    year, q = int(period[:4]), int(period[-1])
    first, last = 3*q-2, 3*q
    yy = rf'(?:{year}|{year-1911})'
    sep = r'(?:[-~/至]|月\s*至)'
    quarter_header = rf'{yy}\s*年(?:度)?\s*0?{first}\s*{sep}\s*0?{last}\s*月'
    ytd_header = rf'{yy}\s*年(?:度)?\s*0?1\s*{sep}\s*0?{last}\s*月'
    quarter_ordinal = rf'{yy}\s*年(?:度)?\s*第?\s*(?:{q}|{"一二三四"[q-1]})\s*季\s*(?:單季|當季)'
    singles = list(re.finditer(r'(?:' + quarter_header + r'|' + quarter_ordinal + r')', flat, re.I))
    if not singles:
        return {}
    # A YTD header before the quarter header means column zero is cumulative.
    ytd = list(re.finditer(ytd_header, flat, re.I))
    first_single = singles[0]
    if ytd and ytd[0].start() < first_single.start():
        return {}
    # Restrict search to the table following the relevant column heading.
    body = flat[first_single.end():]
    # Match labels only, never percentages in surrounding prose or notes.
    labels = r'(?:合併|綜合)?\s*(?:營業|銷貨)?\s*毛利率|毛利百分比'
    value = r'([+-]?\d{1,3}(?:\.\d{1,4})?)\s*%?'
    margins = []
    for m in re.finditer(r'(?<![\w])(?:' + labels + r')\s*[:：]?\s*' + value, body, re.I):
        # A row may contain Q3 and YTD values; take only its first column.
        v = num(m.group(1))
        if v is not None and -100 <= v <= 100:
            margins.append(v)
    if not margins or len(set(margins)) != 1:
        return {}
    return {'gross_margin': margins[0]}


def supplementary_quarter_margin(text, period):
    """Additional conservative fallback for MOPS single-quarter gross margin.

    Only inspect the row-major section after a verified single-quarter header.
    Do not use cumulative-first tables, standalone percentages, or annual totals.
    """
    flat = unicodedata.normalize('NFKC', html.unescape(str(text or '')))
    flat = re.sub(r'\s+', ' ', flat).replace('～', '~').replace('－', '-')
    year, q = int(period[:4]), int(period[-1])
    first, last = 3*q-2, 3*q
    yy = rf'(?:{year}|{year-1911})'
    sep = r'(?:[-~/至]|月\s*至)'
    single = rf'{yy}\s*年(?:度)?\s*0?{first}\s*{sep}\s*0?{last}\s*月'
    cumulative = rf'{yy}\s*年(?:度)?\s*0?1\s*{sep}\s*0?{last}\s*月'
    sm = re.search(single, flat)
    if not sm:
        return {}
    cm = re.search(cumulative, flat)
    if cm and cm.start() < sm.start():
        return {}
    body = flat[sm.end():]
    # First, accept only explicitly labelled gross-margin rows.
    labels = r'(?:合併|綜合)?\s*(?:營業|銷貨)?\s*毛利(?:率|百分比)|毛利百分比'
    number = r'([+-]?\d{1,3}(?:\.\d{1,5})?)\s*%?'
    matches = []
    for m in re.finditer(r'(?:' + labels + r')\s*[:：]?\s*' + number, body, re.I):
        value = num(m.group(1))
        if value is not None and -100 <= value <= 100:
            matches.append(value)
    if matches and len(set(matches)) == 1:
        return {'gross_margin': matches[0]}
    # Otherwise compute from first-column gross profit and sales figures.
    # The row must contain TWO numeric columns if the header has YTD too.
    if not cm or cm.start() < sm.start():
        return {}
    row_number = r'([（(]?\s*[+-]?\d[\d,]*(?:\.\d+)?\s*[）)]?)'
    rows = {
        'revenue': r'(?:合併)?(?:營業|銷貨)收入(?:淨額|合計)?',
        'gross': r'(?:合併)?(?:營業|銷貨)毛利(?:淨額|合計)?',
    }
    found = {}
    for key, label in rows.items():
        vals=[]
        for m in re.finditer(label + r'\s*[:：]?\s*' + row_number + r'\s+' + row_number, body):
            v=num(m.group(1))
            if v is not None: vals.append(v)
        if len(set(vals)) == 1 and vals:
            found[key]=vals[0]
    if found.get('revenue', 0)>0 and 'gross' in found:
        margin=found['gross']/found['revenue']*100
        if -100 <= margin <= 100:
            return {'gross_margin': margin}
    return {}


def mops_airtac_parallel_margin_fallback(text, period):
    """Additive fallback for quarter-first, YTD-second MOPS tables with ratio columns.

    Require an explicit paired period header and financial rows; do not infer
    single-quarter margin from YTD figures or unlabeled percentages.
    """
    flat = unicodedata.normalize('NFKC', html.unescape(str(text or '')))
    flat = re.sub(r'\s+', ' ', flat)
    year, quarter = int(period[:4]), int(period[-1])
    if quarter not in (1, 2, 3, 4):
        return {}
    year_pat = rf'(?:{year}|{year - 1911})'
    q_pat = rf'(?:{quarter}|{"一二三四"[quarter - 1]})'
    # Example: 2026年第三季及前三季度 (also 第三季及前三季).
    paired = (rf'{year_pat}\s*年(?:度)?\s*第?\s*{q_pat}\s*季'
              rf'\s*(?:及|與|和|、|暨)\s*前\s*{q_pat}\s*季(?:度)?')
    header = re.search(paired, flat)
    if not header:
        return {}
    # Only examine the first table after the paired header. Its first column
    # represents the current quarter, before ratios and YTD columns.
    body = flat[header.end():header.end() + 4500]
    row_num = r'([（(]?\s*[+-]?\d[\d,]*(?:\.\d+)?\s*[）)]?)'
    row_labels = {
        'revenue': r'(?:合併)?(?:營業|銷貨)收入(?:淨額|合計)?',
        'gross': r'(?:合併)?(?:營業|銷貨)毛利(?:淨額|合計)?',
    }
    vals = {}
    for key, label in row_labels.items():
        matches = list(re.finditer(label + r'\s*[:：]?\s*' + row_num, body))
        if not matches:
            return {}
        # Multiple currency tables are allowed, but each must independently
        # yield the same gross margin; avoid selecting arbitrary columns.
        vals[key] = [num(m.group(1)) for m in matches[:2]]
    margins = []
    for revenue, gross in zip(vals['revenue'], vals['gross']):
        if revenue is None or gross is None or revenue <= 0:
            continue
        ratio = gross / revenue * 100
        if 0 <= ratio <= 100:
            margins.append(ratio)
    if not margins or max(margins) - min(margins) > 0.03:
        return {}
    return {'gross_margin': round(margins[0], 4)}


def recover_pending_mops_margin(event):
    """Refetch a cached official release with missing margin; never use AI.

    A successful workflow may have retained the EPS from a prior run while
    dropping the raw MOPS detail, so adding a parser alone cannot repair it.
    """
    if event.get('source') != 'mops_official' or not event.get('period'):
        return {}
    existing=event.get('released_metrics', {}).get(event['period'], {})
    if all(existing.get(k) is not None for k in ('eps','gross_margin')):
        return {}
    url=event.get('source_url','')
    if not url.startswith(('https://mopsov.twse.com.tw/mops/web/ajax_t05sr01_1?',
                           'https://mops.twse.com.tw/mops/web/ajax_t05sr01_1?')):
        return {}
    from urllib.parse import urlsplit, parse_qs
    parsed=urlsplit(url)
    args={k:v[-1] for k,v in parse_qs(parsed.query).items()}
    if args.get('COMPANY_ID') != event.get('ticker'):
        return {}
    page=None
    for method in ('post','get'):
        try:
            response=(S.post(parsed.scheme+'://'+parsed.netloc+parsed.path,data=args,timeout=(6,15))
                      if method=='post' else S.get(url,timeout=(6,15)))
            response.raise_for_status()
            response.encoding='utf-8'
            candidate=clean(re.sub(r'<[^>]+>',' ',re.sub(r'<script\b[^>]*>.*?</script>',
                                 '',response.text,flags=re.S|re.I)))
            if event['ticker'] in candidate and ('毛利' in candidate or '每股' in candidate):
                page=candidate
                break
        except Exception:
            continue
    if not page:
        return {}
    period=event['period']
    recovered=narrative_metrics(page,period)
    for parser in (announcement_period_metrics, mops_parallel_quarter_metrics,
                    explicit_quarter_gross_margin, supplementary_quarter_margin,
                    mops_airtac_parallel_margin_fallback):
        result=parser(page,period)
        if result.get('gross_margin') is not None:
            recovered['gross_margin']=result['gross_margin']
            break
    cumulative=official_announcement_ytd(page,period)
    if cumulative:
        # Private return key: not published directly as a single-quarter metric.
        recovered['_official_ytd']=cumulative
    return {k:v for k,v in recovered.items() if k=='_official_ytd' or existing.get(k) is None}


def announcement_period_metrics(text, period):
    """Read period-labelled MOPS financial rows, without relying on fixed wording.

    Only a clearly labelled current-quarter column may supply direct EPS or
    gross margin. Cumulative-only releases continue through event_cumulative.
    """
    raw=unicodedata.normalize('NFKC', html.unescape(str(text or '')))
    flat=clean(raw).replace('－','-').replace('–','-').replace('—','-').replace('～','-')
    year,quarter=int(period[:4]),int(period[-1])
    first,last=3*quarter-2,3*quarter
    yy=rf'(?:{year}|{year-1911})'
    single_headers=[
        rf'{yy}\s*年?\s*0?{first}\s*(?:[-~至/]|月\s*至)\s*0?{last}\s*月',
        rf'{yy}\s*年(?:度)?\s*第?{quarter}\s*季\s*(?:單季|當季)',
    ]
    # A quarter mentioned only in the title is NOT evidence that the figures
    # are single-quarter; require a period-labelled financial table header.
    if not any(re.search(p,flat,re.I) for p in single_headers): return {}
    # Detect the order of period columns. A current quarter must precede the
    # next cumulative column, or appear alone. Reject ambiguous headers.
    cum_pat=rf'{yy}\s*年?\s*0?1\s*(?:[-~至/]|月\s*至)\s*0?{last}\s*月'
    sh=[m for pat in single_headers for m in re.finditer(pat,flat,re.I)]
    cm=list(re.finditer(cum_pat,flat,re.I))
    if not sh or (cm and min(m.start() for m in cm)<min(m.start() for m in sh)):
        return {}
    # MOPS renders a row-major table; its HTML may already have been flattened.
    # Match each financial label and stop at the next label to prevent pulling
    # a number from an unrelated row.
    labels={
        'eps':r'(?:合併)?基本每股(?:盈餘|純益)(?:\s*\([^)]*\))*',
        'revenue':r'(?:合併)?營業收入(?:淨額|合計)?',
        'gross':r'(?:合併)?營業毛利(?:淨額|合計)?(?:\s*\([^)]*\))?',
    }
    any_label=re.compile('|'.join(r'(?:'+x+r')' for x in labels.values()),re.I)
    numbers={}
    for key,pattern in labels.items():
        vals=[]
        for m in re.finditer(pattern,flat,re.I):
            tail=flat[m.end():]
            next_label=any_label.search(tail)
            if next_label: tail=tail[:next_label.start()]
            # A short row may contain a unit, colon, and several period columns.
            tail=tail[:150]
            if re.search(r'去年|上年|同比|年增|變動|增減',tail[:20]): continue
            found=re.findall(r'(?<![\dA-Za-z])\(?[+-]?\d[\d,]*(?:\.\d+)?\)?(?![\dA-Za-z])',tail)
            if not found: continue
            v=num(found[0]);
            if v is not None: vals.append(v)
        if len(set(vals))==1 and vals: numbers[key]=vals[0]
    out={}
    if 'eps' in numbers: out['eps']=numbers['eps']
    if numbers.get('revenue',0)>0 and 'gross' in numbers:
        margin=numbers['gross']/numbers['revenue']*100
        if -100<=margin<=100: out['gross_margin']=margin
    return out


def explicit_date_range_quarter_eps(text, period):
    """Additive: parse a clearly identified single-quarter EPS in MOPS 7/1-9/30 tables.

    Reject YTD-first layouts and never derive EPS from net income or shares.
    """
    flat = unicodedata.normalize('NFKC', html.unescape(str(text or '')))
    flat = re.sub(r'\s+', ' ', flat).replace('～', '~').replace('－', '-')
    year, q = int(period[:4]), int(period[-1])
    first, last = 3*q-2, 3*q
    yy = rf'(?:{year}|{year-1911})'
    sep = r'(?:[-~/至]|月\s*至)'
    date_range = rf'{yy}\s*年(?:度)?\s*0?{first}\s*(?:月)?\s*(?:/\s*0?1)?\s*{sep}\s*0?{last}\s*(?:月)?\s*(?:/\s*(?:28|29|30|31))?'
    single = re.search(date_range, flat, re.I)
    if not single:
        return {}
    ytd = re.search(rf'{yy}\s*年(?:度)?\s*0?1\s*(?:月)?\s*(?:/\s*0?1)?\s*{sep}\s*0?{last}\s*(?:月)?\s*(?:/\s*(?:28|29|30|31))?', flat, re.I)
    if ytd and ytd.start() < single.start() and (first != 1):
        return {}
    # Only financial rows following the matching quarter header.
    body = flat[single.end():]
    label = r'(?:合併)?(?:基本)?每股(?:稅後)?(?:盈餘|純益|損益)(?:\s*\([^)]*\))?'
    number = r'([（(]?\s*[+-]?\d[\d,]*(?:\.\d+)?\s*[）)]?)'
    found = []
    for m in re.finditer(label + r'\s*[:：]?\s*' + number, body, re.I):
        v = num(m.group(1))
        if v is not None and -1000 <= v <= 1000:
            found.append(v)
    return {'eps': found[0]} if found and len(set(found)) == 1 else {}


def today_planned_source_candidates(ticker, name, period, today, fetcher=None):
    """Opt-in, fail-closed RSS discovery for today's scheduled earnings only.

    RSS snippets are leads, not evidence: two independent named publishers must
    agree on an explicit single-quarter actual margin. Never use forecast text.
    """
    import xml.etree.ElementTree as ET
    from urllib.parse import quote
    from urllib.request import Request, urlopen
    from urllib.parse import urlparse
    q = int(period[-1]); year = int(period[:4])
    query = f'{ticker} {name} {year} 第{q}季 單季 毛利率 法說 財報'
    url = 'https://news.google.com/rss/search?q=' + quote(query) + '&hl=zh-TW&gl=TW&ceid=TW:zh-Hant'
    try:
        if fetcher is None:
            def fetcher(u):
                with urlopen(Request(u,headers={'User-Agent':'Mozilla/5.0'}),timeout=8) as response:
                    return response.read(250000)
        root=ET.fromstring(fetcher(url))
    except Exception as exc:
        SOURCE_ERRORS.append('today_news_discovery/'+ticker+':'+type(exc).__name__)
        return None
    matched={}
    for item in root.findall('.//item')[:30]:
        title=clean(item.findtext('title'))
        desc=clean(re.sub(r'<[^>]+>', ' ', item.findtext('description') or ''))
        text=title+' '+desc
        publisher=clean(item.findtext('source'))
        if not publisher or not (ticker in text or name in text): continue
        if not re.search(rf'(?:{year}|{year-1911})\s*年?\s*(?:第?\s*{q}\s*季|Q\s*{q})|(?:第?\s*{q}\s*季|Q\s*{q})',text,re.I): continue
        if re.search(r'預估|預期|預測|估計|估算|財測|展望|預計|上看|有望|forecast|guidance',text,re.I): continue
        if re.search(r'累計|前三季|前[一二三四]季|1\s*[-~至]\s*9月',text): continue
        m=re.search(r'(?:單季|當季|第\s*'+str(q)+r'\s*季|Q\s*'+str(q)+r').{0,60}?毛利率\s*(?:為|達|約|:|：)?\s*(\d{1,2}(?:\.\d+)?)\s*%',text,re.I)
        if not m: continue
        value=float(m.group(1))
        if not 0 <= value <= 100: continue
        matched.setdefault(value,{})[publisher]={'publisher':publisher,'url':clean(item.findtext('link')),'evidence':text[:250]}
    for value,sources in matched.items():
        if len(sources)>=2:
            return {'gross_margin':value,'gross_margin_source':{'source_label':'當日財報新聞交叉驗證','sources':list(sources.values())[:3]},'gross_margin_validation':'today_planned_two_sources'}
    return None


def direct_quarter_metrics(text, period):
    """Only explicit single-quarter values; never segment margin or YTD EPS."""
    text = unicodedata.normalize('NFKC', clean(text))
    y, q = int(period[:4]), int(period[-1])
    quarter = rf"(?:{y}|{y-1911})\s*年(?:度)?\s*第?\s*(?:{q}|{'一二三四'[q-1]})\s*季"
    result = {}
    # A year/quarter immediately preceding EPS prevents subsidiary contribution EPS
    # and '前三季累計' being mistaken for this quarter.
    for label, key in [(r'(?:基本)?每股(?:稅後)?(?:盈餘|純益)|EPS', 'eps'), (r'(?:合併)?毛利率', 'gross_margin')]:
        pattern = quarter + r"(?:自結|合併|單季|本公司|之|的|\s)*" + r"(?:" + label + r")\s*[:：為達約]?\s*(?:新[臺台]幣)?\s*([+-]?[\d,]+(?:\.\d+)?)"
        values = {num(m.group(1)) for m in re.finditer(pattern, text, re.I)}
        values.discard(None)
        if len(values) == 1: result[key] = values.pop()
    return result


def cached_official_announcements(now):
    """Read-only recovery from the existing official announcement cache."""
    from urllib.parse import urlparse
    out = []
    for row in load_json(DATA/'self_reports_history.json', {}).get('items', []):
        date = row.get('publish_date', '')
        if not (now.date()-timedelta(days=14)).isoformat() <= date <= now.date().isoformat(): continue
        url = row.get('source_url', '')
        if urlparse(url).hostname not in ('mops.twse.com.tw', 'mopsov.twse.com.tw'): continue
        if not is_report_subject(row.get('subject', '')): continue
        out.append(dict(ticker=row['ticker'], name=row.get('name', ''), date=date,
                        time=row.get('publish_time', ''), subject=row['subject'],
                        raw={'說明':row.get('detail', '')}, source_url=url))
    return out


def financial_snapshot():
    rows = []

    for market, url in (
        ("twse", TWSE_IS),
        ("tpex", TPEX_IS),
    ):
        try:
            a = rows_from_api(url)
        except Exception as e:
            print("financial fail", market, type(e).__name__)
            SOURCE_ERRORS.append("financial/"+market+":"+type(e).__name__)
            continue

        for r in a:
            t = str(
                pick(
                    r,
                    ["公司代號", "證券代號"],
                    "",
                )
            ).strip()

            yy = pick(r, ["年度", "Year"], "")
            qq = pick(r, ["季別", "Season"], "")

            if (
                not re.fullmatch(r"\d{4}", t)
                or yy in ("", None)
                or qq in ("", None)
            ):
                continue

            try:
                y = int(
                    float(
                        str(yy).replace(",", "")
                    )
                )
                if y < 1911:
                    y += 1911

                q = int(
                    float(
                        str(qq).replace(",", "")
                    )
                )
            except Exception:
                continue

            rows.append(
                {
                    "ticker": t,
                    "market": market,
                    "period": f"{y}-Q{q}",
                    "cum_revenue": num(
                        pick(
                            r,
                            [
                                "營業收入",
                                "營業收入合計",
                                "Revenue",
                            ],
                            None,
                        )
                    ),
                    "cum_gross": num(
                        pick(
                            r,
                            [
                                "營業毛利（毛損）淨額",
                                "營業毛利（毛損）",
                                "營業毛利(毛損)",
                                "營業毛利",
                                "GrossProfit",
                            ],
                            None,
                        )
                    ),
                    "cum_eps": num(
                        pick(
                            r,
                            [
                                "基本每股盈餘（元）",
                                "基本每股盈餘(元)",
                                "基本每股盈餘",
                                "BasicEarningsPerShare",
                            ],
                            None,
                        )
                    ),
                }
            )

    return rows

def merge_history(snapshot):
    hist = load_json(
        HISTORY,
        {"rows": []},
    )

    by = {}

    for r in hist.get("rows", []):
        if (
            r.get("ticker")
            and r.get("period")
        ):
            by[
                (
                    r["ticker"],
                    r["period"],
                )
            ] = r

    for r in snapshot:
        key=(r["ticker"],r["period"])
        by[key]={**by.get(key,{}),**{k:v for k,v in r.items() if v is not None}}

    rows = list(by.values())

    rows.sort(
        key=lambda x: (
            x.get("period", ""),
            x.get("ticker", ""),
        )
    )

    save_json(
        HISTORY,
        {
            "version": VERSION,
            "updated_at": now_tpe().isoformat(
                timespec="minutes"
            ),
            "rows": rows,
        },
    )

    return by

# Verified, period-specific standalone results. 2026-09-02 stock-dividend
# changed Wiwynn's weighted-average share basis. Its pre-dividend H1 YTD
# EPS (156.38) must not be subtracted from post-dividend Q3 YTD (94.04).
# Sources: https://www.wiwynn.com/zh/investors (2026 Q2 and Q3 releases).
# This is intentionally narrow: do not silently change other issuers' EPS.
VERIFIED_COMPANY_QUARTER_EPS = {
    ('6669', '2026-Q2'): 80.43,
    ('6669', '2026-Q3'): 41.46,
}


def verified_single_quarter_eps(ticker, period):
    return VERIFIED_COMPANY_QUARTER_EPS.get((str(ticker), str(period)))


def enforce_verified_quarter_eps(metrics, ticker, period):
    """Prevent cached/incorrect YTD subtraction from overruling issuer release."""
    verified = verified_single_quarter_eps(ticker, period)
    if verified is not None:
        metrics['eps'] = verified
        metrics['eps_basis'] = 'issuer_verified_single'
        metrics.pop('eps_news_source', None)
    return metrics


def reviewed_attention_quarter(detail, period):
    """Require review evidence for this quarter, not just the trailing year."""
    text = re.sub(r'\s+', '', unicodedata.normalize('NFKC', detail))
    y, q = int(period[:4]), int(period[-1])
    date = rf'(?:{y}|{y-1911})年第?[{q}{"一二三四"[q-1]}]季'
    # TPEx usually specifies review status in a separate note. Do not cross
    # into the next note or accept "未經會計師查核" as evidence.
    if re.search(r'(?:最近一個?季|單季)' + date +
                 r'(?:(?!最近四季|未|自結|。).){0,85}經會計師(?:查核|核閱)', text):
        return True
    if re.search(r'(?:最近一個?季|單季)(?:與去年同期)?\(?' + date + r'(?:查核|核閱)數', text):
        return True
    # In the standard horizontal table the basis labels are in column
    # order: monthly, quarterly, trailing four quarters.
    header = re.split(r'營業收入|營收|稅前|每股盈餘\(元\)', text, maxsplit=1)[0]
    match = re.search(r'(?:最近一個?月|單月).{0,60}?(?:最近一個?季|單季)', header)
    if not match:
        return False
    _, _, quarter = header[match.end():].partition('自結')
    return bool(re.match(r'[數金額()%同期增減]{0,12}(?:IFRS-?)?(?:合併|個別|個體)?'
                         r'(?:財報|經?會計師)?(?:查核|核閱)', quarter))


def attention_quarter_index(items):
    """Recheck the MOPS filing identity and the dated EPS row before reuse."""
    from update_self_reports import _matches_notice, attention_metrics

    values, reviewed = {}, {}
    for item in items:
        if (item.get('match_reason') != 'attention_trading' or item.get('source') != 'mops_ajax'
                or item.get('source_error') or item.get('eps_parse_status') != 'parsed'):
            continue
        ticker, period = item.get('ticker'), item.get('quarter_period')
        published, clock = item.get('publish_date'), item.get('publish_time')
        detail = item.get('detail') or ''
        url = urlsplit(item.get('source_url') or '')
        params = parse_qs(url.query)
        if (url.scheme != 'https' or url.netloc not in ('mops.twse.com.tw', 'mopsov.twse.com.tw')
                or url.path != '/mops/web/ajax_t05sr01_1'
                or not re.fullmatch(r'20\d\d-Q[1-4]', period or '')
                or not re.fullmatch(r'\d{4}', ticker or '')
                or not published or not clock or not params.get('SEQ_NO', [''])[0].isdigit()
                or params.get('COMPANY_ID') != [ticker]
                or params.get('SPOKE_DATE') != [published.replace('-', '')]
                or params.get('SPOKE_TIME') != [clock.replace(':', '')]
                or not _matches_notice(detail, {k:v[0] for k,v in params.items()})):
            continue
        parsed = attention_metrics(detail, published)
        eps = parsed.get('quarter_eps')
        if eps is None or eps != item.get('quarter_eps') or parsed.get('quarter_period') != period:
            continue
        key = ticker, period
        values.setdefault(key, set()).add(eps)
        if reviewed_attention_quarter(detail, period):
            old = reviewed.get(key)
            if not old or (published, clock) > (old['publish_date'], old['publish_time']):
                reviewed[key] = item
    return {key: row for key, row in reviewed.items() if len(values[key]) == 1}


def apply_attention_quarters(reports, upcoming, items):
    """Prefer an unambiguous, reviewed single quarter to subtracting two YTD EPS."""
    index = attention_quarter_index(items)
    changes = {'eps': 0, 'prev_eps': 0}
    reports, upcoming = list(reports), list(upcoming)
    # If a direct quarterly release contradicts a rounded attention table,
    # that table must not be carried over to the next report's comparison.
    for row in reports + upcoming:
        for prefix in ('', 'prev_'):
            key = (row['ticker'], row.get(prefix+'period'))
            item = index.get(key)
            if not item:
                continue
            basis, eps = row.get(prefix+'eps_basis'), row.get(prefix+'eps')
            if ((not prefix and item['publish_date'] < (row.get('official_announcement_date') or ''))
                    or (basis in ('reported_single', 'issuer_reported_single', 'issuer_verified_single')
                        and eps is not None and eps != item['quarter_eps'])):
                index.pop(key)

    def apply(row, prefix):
        period, ticker = row.get(prefix+'period'), row['ticker']
        key = prefix+'eps'
        item = index.get((ticker, period))
        if (not item or verified_single_quarter_eps(ticker, period) is not None
                or (row.get(key) is not None and row.get(key+'_basis') not in
                    ('cumulative_difference', 'attention_single_quarter'))):
            return
        if prefix and period != previous(row['period']):
            return
        changes[key] += int(row.get(key) != item['quarter_eps'])
        row[key] = item['quarter_eps']
        row[key+'_basis'] = 'attention_single_quarter'
        row[key+'_source_url'] = item['source_url']
        row.pop(key+'_news_source', None)

    for report in reports:
        apply(report, '')
        apply(report, 'prev_')
    for planned in upcoming:
        apply(planned, 'prev_')
    return changes


def valid_margin(value):
    """Percentage-level sanity check; never publish a mathematically impossible gross margin."""
    value = num(value)
    return value is not None and -100 <= value <= 100


def safe_margin(gross, revenue):
    """Compute quarter margin only from a usable same-unit gross/revenue pair."""
    gross, revenue = num(gross), num(revenue)
    if gross is None or revenue is None or revenue <= 0:
        return None
    margin = 100 * gross / revenue
    return round(margin, 6) if valid_margin(margin) else None


def verified_official_over_100_margin(by, ticker, period, margin):
    # Allow narrow >100% only when BOTH YTD periods are sourced from MOPS.

    # Negative quarterly COGS can create a genuine gross margin >100%.
    # Never grant this exception to scraped news or a lone unpaired metric.
    if not (100 < margin <= 105) or period.endswith('Q1'):
        return False
    current=by.get((ticker,period),{})
    prior=by.get((ticker,previous(period)),{})
    if current.get('source') not in ('board_announcement','mops_t163sb04','mops_official'):
        return False
    if prior.get('source') not in ('board_announcement','mops_t163sb04','mops_official'):
        return False
    if not ytd_margin_consistent(by,ticker,period):
        return False
    rev=num(current.get('cum_revenue')); prev_rev=num(prior.get('cum_revenue'))
    gp=num(current.get('cum_gross')); prev_gp=num(prior.get('cum_gross'))
    return (None not in (rev,prev_rev,gp,prev_gp) and rev>prev_rev>=0
            and gp>=prev_gp>=0 and abs(100*(gp-prev_gp)/(rev-prev_rev)-margin)<0.005)


def ytd_margin_consistent(by, ticker, period):
    """Reject a quarter derived from decreasing positive YTD revenue/gross.

    This happens for 3587 2026-Q3: published 9M revenue/gross are both
    below the previous published 6M totals. A single-quarter ratio inferred
    from those two snapshots is not reliable. An independently verified
    direct single-quarter value can still be used.
    """
    if period.endswith('Q1'):
        return True
    now, prev = by.get((ticker, period), {}), by.get((ticker, previous(period)), {})
    for field in ('cum_revenue', 'cum_gross'):
        current, prior = num(now.get(field)), num(prev.get(field))
        if current is not None and prior is not None and current < prior and prior >= 0:
            return False
    return True


def single_metrics(by, t, p):
    """Use issuer single-quarter EPS first, or a same-year YTD difference.

    Exception: corporate actions can cause YTD EPS to be restated using a
    different share denominator across successive filings. For such periods,
    only an independently verified single-quarter figure is acceptable.
    """
    r = by.get((t, p), {})
    rev, gp = r.get('cum_revenue'), r.get('cum_gross')
    eps = r.get('single_eps')
    eps_basis = 'reported_single' if eps is not None else None
    if p.endswith('Q1'):
        if eps is None and r.get('cum_eps') is not None:
            eps = r['cum_eps']
            eps_basis = 'cumulative_q1'
    else:
        prior = by.get((t, previous(p)), {})
        def delta(value, key):
            base = prior.get(key)
            return value - base if value is not None and base is not None else None
        rev, gp = delta(rev, 'cum_revenue'), delta(gp, 'cum_gross')
        if eps is None and r.get('cum_eps') is not None and prior.get('cum_eps') is not None:
            if verified_single_quarter_eps(t, p) is None:
                eps = round(r['cum_eps'] - prior['cum_eps'], 2)
                eps_basis = 'cumulative_difference'
    direct = r.get('official_quarter_facts') or {}
    if direct.get('eps') is not None:
        eps = direct['eps']
        eps_basis = 'reported_single'
    gm = direct.get('gross_margin')
    if not valid_margin(gm):
        gm = None
    if gm is None and ytd_margin_consistent(by, t, p):
        gm = safe_margin(gp, rev)
        if gm is None and rev is not None and gp is not None and num(rev) and num(rev)>0:
            candidate=round(100*num(gp)/num(rev),6)
            if verified_official_over_100_margin(by,t,p,candidate):
                gm=candidate
    return enforce_verified_quarter_eps(
        dict(eps=eps, gross_margin=gm,
             eps_basis=eps_basis), t, p)


class QuarterInlineParser(HTMLParser):
    """Read inline XBRL from XML or HTML without relying on context ID names."""
    def __init__(self):
        super().__init__(convert_charrefs=True)
        self.contexts = {}; self.units = {}; self.facts = []
        self.current = None; self.stack = []
    def handle_starttag(self, tag, attrs):
        local = tag.split(':')[-1].lower(); attrs = dict(attrs)
        if self.current is None and local in ('context', 'unit', 'nonfraction'):
            self.current = {'kind':local, 'attrs':attrs, 'values':{}, 'text':[], 'dimensions':False}
            self.stack = []
        if self.current is not None:
            self.stack.append(local)
            if local in ('segment','scenario','explicitmember','typedmember'):
                self.current['dimensions'] = True
    def handle_startendtag(self, tag, attrs):
        self.handle_starttag(tag,attrs); self.handle_endtag(tag)
    def handle_data(self, data):
        if self.current is not None:
            self.current['text'].append(data)
            if self.stack:
                key=self.stack[-1]
                self.current['values'].setdefault(key,[]).append(data)
    def handle_endtag(self, tag):
        local=tag.split(':')[-1].lower()
        if self.current is None: return
        if local == self.current['kind']:
            obj=self.current
            if local == 'context': self.contexts[obj['attrs'].get('id')]=obj
            elif local == 'unit': self.units[obj['attrs'].get('id')]=obj
            else: self.facts.append(obj)
            self.current=None;self.stack=[]
        elif local in self.stack:
            self.stack=self.stack[:len(self.stack)-1-self.stack[::-1].index(local)]


def filing_quarter_facts(raw, ticker, period):
    """Accept only exact company, single-quarter dates, basic EPS and TWD/share units."""
    import calendar
    from collections import defaultdict
    year,q=int(period[:4]),int(period[-1])
    start=f'{year}-{3*q-2:02}-01'
    end=f'{year}-{3*q:02}-{calendar.monthrange(year,3*q)[1]:02}'
    parser=QuarterInlineParser()
    parser.feed(raw.decode('utf-8-sig',errors='replace') if isinstance(raw,bytes) else raw)
    def value(obj,k):return ''.join(obj['values'].get(k,[])).strip()
    contexts={key for key,obj in parser.contexts.items()
              if not obj['dimensions'] and
              (value(obj,'identifier'),value(obj,'startdate'),value(obj,'enddate')) == (str(ticker),start,end)}
    units={key:tuple(v.strip().split(':')[-1].lower() for v in obj['values'].get('measure',[]) if v.strip())
           for key,obj in parser.units.items()}
    tags={'basicearningslosspershare':'eps','basicearningspershare':'eps',
          'revenue':'rev','operatingrevenue':'rev','operatingrevenues':'rev',
          'grossprofit':'gp','grossprofitlossfromoperations':'gp','grossprofitloss':'gp'}
    amounts=defaultdict(set)
    for obj in parser.facts:
        a=obj['attrs'];k=tags.get(a.get('name','').split(':')[-1].lower())
        if (not k or a.get('contextref') not in contexts or
                a.get('xsi:nil','').lower() in ('true','1') or
                units.get(a.get('unitref')) != (('twd','shares') if k=='eps' else ('twd',))): continue
        # Unknown transformations must not silently change the numeric value.
        fmt=a.get('format','').split(':')[-1].lower()
        if fmt not in ('','numdotdecimal','num-dot-decimal','numcommadot','zerodash','fixed-zero'):continue
        v=0.0 if fmt in ('zerodash','fixed-zero') else num(''.join(obj['text']))
        if v is None:continue
        try:v *= 10 ** int(a.get('scale','0'))
        except (ValueError,OverflowError):continue
        if a.get('sign')=='-':v=-abs(v)
        if math.isfinite(v):amounts[k].add(v)
    def one(k):return next(iter(amounts[k])) if len(amounts[k])==1 else None
    return {k:v for k,v in {'eps':one('eps'),'gross_margin':safe_margin(one('gp'),one('rev'))}.items() if v is not None}


def backfill_quarter_facts(by, events, upcoming):
    """Today's current/prior quarters first; bounded retries with persisted outcomes."""
    now=now_tpe();today=now.date().isoformat();pending={}
    for x in list(events.values())+list(upcoming.values()):
        t,p=x['ticker'],x['period'];published=x.get('publish_date') or ''
        is_released=(t,p) in events
        priority=0 if is_released and published==today else 1 if is_released else 2
        for key in ([(t,p)] if is_released else [])+[(t,previous(p))]:
            row=by.get(key,{})
            metrics=single_metrics(by,*key)
            released=x.get('released_metrics',{}).get(key[1],{})
            if all(metrics.get(k) is not None or released.get(k) is not None for k in ('eps','gross_margin')):continue
            # A changed parser must get a fresh attempt; otherwise wait 30 minutes.
            stamp=row.get('quarter_lookup_at','')
            if row.get('quarter_lookup_version')==QUARTER_LOOKUP_VERSION and stamp:
                try:
                    if 0 <= (now-datetime.fromisoformat(stamp)).total_seconds() < 1800:continue
                except (ValueError,TypeError):pass
            rank=(priority,stamp,0 if key[1]==p else 1,t,key[1])
            if key not in pending or rank<pending[key]:pending[key]=rank
    # Reserve a few slots for older entries while giving new announcements priority.
    ranked=sorted(pending,key=pending.get)
    urgent=[k for k in ranked if pending[k][0]==0]
    backlog=[k for k in ranked if pending[k][0]!=0]
    selected=urgent[:40]+backlog[:max(8,48-min(40,len(urgent)))]
    started=time.monotonic()
    for t,p in selected:
        if time.monotonic()-started>110:break
        row=by.setdefault((t,p),dict(ticker=t,period=p))
        row.update(quarter_lookup_at=now.isoformat(timespec='minutes'),quarter_lookup_version=QUARTER_LOOKUP_VERSION)
        errors=[];facts={};source=''
        for host in ('mopsov.twse.com.tw','mops.twse.com.tw'):
            if time.monotonic()-started>110:break
            url=f'https://{host}/server-java/t164sb01'
            try:
                # Keep the official YYYYQn filename, not a cumulative-report endpoint.
                res=S.get(url,params={'step':'3','SYEAR':p[:4],
                    'file_name':f'tifrs-fr1-m1-ci-cr-{t}-{p.replace("-","")}.html'},timeout=(3,6))
                res.raise_for_status()
                parsed=filing_quarter_facts(res.content,t,p)
                if parsed:
                    facts.update(parsed);source=res.url
                    if facts.get('eps') is not None:break
                else:errors.append('no_matching_single_quarter_facts')
            except Exception as exc:errors.append(type(exc).__name__)
        if facts:
            # Never erase another verified field when this response is partial.
            row.setdefault('official_quarter_facts',{}).update(facts)
            row['quarter_filing_url']=source
        row['quarter_lookup_status']='complete' if row.get('official_quarter_facts',{}).get('eps') is not None else 'pending'
        row['quarter_lookup_errors']=errors
        if row['quarter_lookup_status']=='pending':
            print('quarter filing pending',t,p,','.join(errors),flush=True)


def f(v, s=""):
    return (
        "單季資料待補"
        if v is None
        else f"{float(v):.2f}{s}"
    )

def tg(text):
    token = os.getenv(
        "TELEGRAM_BOT_TOKEN",
        "",
    ).strip()

    chat = os.getenv(
        "TELEGRAM_CHAT_ID",
        "",
    ).strip()

    if not token or not chat:
        return False

    r = S.post(
        f"https://api.telegram.org/bot{token}/sendMessage",
        data={
            "chat_id": chat,
            "text": text,
            "disable_web_page_preview": True,
        },
        timeout=30,
    )

    r.raise_for_status()
    return r.json().get("ok") is True

# Historical records use the same cumulative basis as the official income table
class FinancialTableParser(HTMLParser):
    def __init__(self):
        super().__init__(); self.rows=[]; self.row=[]; self.cell=None
    def handle_starttag(self, tag, attrs):
        if tag=='tr': self.row=[]
        if tag in ('td','th'): self.cell=[]
    def handle_data(self, data):
        if self.cell is not None: self.cell.append(data)
    def handle_endtag(self,tag):
        if tag in ('td','th') and self.cell is not None:
            self.row.append(clean(' '.join(self.cell))); self.cell=None
        if tag=='tr' and self.row: self.rows.append(self.row); self.row=[]


def historical_rows(page, period, market):
    page_text=clean(re.sub('<[^>]+>',' ',page))
    roc=int(period[:4])-1911; quarter=int(period[-1])
    # This endpoint echoes quarter in Chinese but does not echo year in its result HTML
    # Year is bound to the explicit POST request, never taken from a latest snapshot
    qword={1:'一',2:'二',3:'三',4:'四'}[quarter]
    if not (re.search(rf"{roc}\s*年\s*第?\s*0?{quarter}\s*季",page_text) or re.search(rf"公司第{qword}季資料",page_text)):
        return []
    parser=FinancialTableParser(); parser.feed(page); header=None; out=[]
    for row in parser.rows:
        row=[re.sub(r'\s+','',c) for c in row]
        if any('公司代號' in c for c in row) and any('每股盈餘' in c for c in row):
            header=row; continue
        if not header or len(row)!=len(header): continue
        record=dict(zip(header,row))
        ticker=next((v for k,v in record.items() if '公司代號' in k),'')
        if not re.fullmatch(r'\d{4}',ticker): continue
        def val(words):
            return next((num(v) for k,v in record.items() if any(w in k.replace(' ','') for w in words)),None)
        out.append(dict(ticker=ticker,market=market,period=period,
                        cum_eps=val(['基本每股盈餘']),cum_revenue=val(['營業收入']),
                        cum_gross=val(['營業毛利（毛損）淨額']) if any('營業毛利（毛損）淨額' in k for k in record) else val(['營業毛利']),source='mops_t163sb04'))
    return out


def backfill_history(by, periods, targets=None):
    errors=[]
    # Each market/quarter is one full-market query, not one request per company
    for period in sorted(periods):
        for market,kind in [('twse','sii'),('tpex','otc')]:
            existing=[r for (t,p),r in by.items() if p==period and r.get('market')==market]
            needed=(targets or {}).get(period,set())
            if needed and all((t,period) in by and all(by[(t,period)].get(k) is not None for k in ('cum_eps','cum_revenue','cum_gross')) for t in needed): continue
            payload=dict(encodeURIComponent='1',step='1',firstin='1',off='1',isQuery='Y',TYPEK=kind,year=str(int(period[:4])-1911),season=f'{int(period[-1]):02d}')
            success=False
            for base in ['https://mopsov.twse.com.tw','https://mops.twse.com.tw']:
                try:
                    res=S.post(base+'/mops/web/ajax_t163sb04',data=payload,timeout=(10,30))
                    res.raise_for_status(); res.encoding='utf-8'
                    records=historical_rows(res.text,period,market)
                    if not records: raise ValueError('historical table unavailable or schema mismatch')
                    for r in records: by[(r['ticker'],period)]={**by.get((r['ticker'],period),{}),**{k:v for k,v in r.items() if v is not None}}
                    success=True; break
                except Exception as exc: error=type(exc).__name__
            if not success: errors.append(f'{market}/{period}: {error}')
    return errors


def announcement_text(x):
    raw=x.get('raw',{})
    return clean(' '.join([x.get('subject',''),str(pick(raw,['說明','內容','Description'],''))]))


def daily_mops_news():
    # Daily MOPS is generally fresher than the OpenAPI feed
    from update_self_reports import parse_rows, extract_detail_params
    out=[]
    for base in ['https://mopsov.twse.com.tw','https://mops.twse.com.tw']:
        try:
            r=S.post(base+'/mops/web/ajax_t05sr01_1',data={'step':'0','firstin':'true','TYPEK':'all'},timeout=(10,30))
            r.raise_for_status();r.encoding='utf-8'
            for row in parse_rows(r.text):
                m=re.match(r'(\d{4})\s+(.+?)\s+(\d{2,3}/\d{1,2}/\d{1,2})\s+(\d{2}:\d{2}:\d{2})\s+(.+)',row['text'])
                if not m: continue
                ticker,name,day,clock,subject=m.groups()
                if not (is_preview_subject(subject) or is_result_candidate(subject)): continue
                date=roc_date(day); params=extract_detail_params(row['attrs'],ticker,date,clock)
                if not params.get('seq_no'): continue
                payload=dict(firstin='true',TYPEK='all',step='1',COMPANY_ID=ticker,SPOKE_DATE=date.replace('-',''),SPOKE_TIME=clock.replace(':',''),SEQ_NO=params['seq_no'])
                payload['skey']=params.get('skey') or ticker+date.replace('-','')+params['seq_no']
                detail=S.post(base+'/mops/web/ajax_t05sr01_1',data=payload,timeout=(10,30))
                detail.raise_for_status();detail.encoding='utf-8'
                page=re.sub(r'<script\b[^>]*>.*?</script>','',detail.text,flags=re.S|re.I)
                text=clean(re.sub('<[^>]+>',' ',page))
                if ticker not in text or day not in text: continue
                out.append(dict(ticker=ticker,name=name,date=date,time=clock,subject=subject,raw={'說明':text},source_url=base+'/mops/web/ajax_t05sr01_1?'+urlencode(payload)))
            if out or '公司代號' in r.text: break
        except Exception as exc:
            print('daily MOPS',type(exc).__name__)
            SOURCE_ERRORS.append('daily_mops:'+type(exc).__name__)
    return out


SCAN_STATUS = {}

def historical_mops_news():
    """Recover announcements missed between runs; scan all companies, not theme lists."""
    from update_self_reports import parse_rows, extract_detail_params, mops_headers
    state_path=DATA/'quarterly_earnings_scan.json'
    state=load_json(state_path,{})
    today=now_tpe().date()
    try: start=datetime.strptime(state.get('through',''),'%Y-%m-%d').date()-timedelta(days=3)
    except ValueError: start=today-timedelta(days=45)
    start=max(min(start,today-timedelta(days=14)),today-timedelta(days=90))
    out=[]; successful=True; cursor=start; started=time.monotonic()
    while cursor<=today:
        if time.monotonic()-started > 180:
            successful=False;SOURCE_ERRORS.append('announcement_scan:time_budget');break
        import calendar
        end=min(today,cursor.replace(day=calendar.monthrange(cursor.year,cursor.month)[1]))
        ok=False; last_error='no validated response'
        for base in ['https://mopsov.twse.com.tw','https://mops.twse.com.tw']:
            try:
                payload={'firstin':'1','step':'1','off':'1','TYPEK':'all','year':str(cursor.year-1911),
                         'month':str(cursor.month),'b_date':str(cursor.day),'e_date':str(end.day),
                         'keyword4':'','co_id':'','queryName':'co_id'}
                r=S.post(base+'/mops/web/ajax_t05st01',data=payload,headers=mops_headers(),timeout=(10,35))
                r.raise_for_status();r.encoding='utf-8'
                page=r.text
                if not ('公司代號' in page and ('主旨' in page or '發言日期' in page)):
                    if re.search(r'查無資料|查無所需資料',page): ok=True;break
                    raise ValueError('announcement schema unavailable')
                rows=parse_rows(page); dated=0
                for row in rows:
                    if time.monotonic()-started > 180: raise TimeoutError('announcement scan time budget; will retry next run')
                    text=row['text']
                    # Header and nested outer table rows must not be mistaken for announcements
                    m=re.match(r'\s*(\d{4})\s+(.*?)\s+((?:\d{3}|20\d{2})/\d{1,2}/\d{1,2})\s+(\d{1,2}:\d{2}:\d{2})\s+(.+)',text)
                    if not m: continue
                    t,name,day,clock,title=m.groups()
                    parts=[int(v) for v in day.split('/')];parts[0]+=1911 if parts[0]<1911 else 0
                    date=datetime(*parts).date().isoformat()
                    if not cursor.isoformat()<=date<=end.isoformat(): continue
                    dated+=1
                    if not (is_preview_subject(title) or is_result_candidate(title)): continue
                    if is_result_candidate(title) and date < (today-timedelta(days=14)).isoformat(): continue
                    known=extract_planned_date(title,date)
                    if is_preview_subject(title) and known and known < today.isoformat(): continue
                    params=extract_detail_params(row['attrs'],t,date,clock)
                    detail='';url=base+'/mops/web/t05st01?'+urlencode({'co_id':t,'year':str(parts[0]-1911)})
                    if params.get('seq_no'):
                        dp=dict(firstin='true',TYPEK='all',step='1',COMPANY_ID=t,SPOKE_DATE=date.replace('-',''),SPOKE_TIME=clock.replace(':',''),SEQ_NO=params['seq_no'])
                        dp['skey']=params.get('skey') or t+dp['SPOKE_DATE']+dp['SEQ_NO']
                        try:
                            dr=S.post(base+'/mops/web/ajax_t05sr01_1',data=dp,headers=mops_headers(),timeout=(10,25))
                            dr.raise_for_status();dr.encoding='utf-8'
                            detail=clean(re.sub('<[^>]+>',' ',dr.text))
                            if t not in detail: detail=''
                            else: url=base+'/mops/web/ajax_t05sr01_1?'+urlencode(dp)
                        except Exception:
                            successful=False;SOURCE_ERRORS.append('detail/'+t+'/'+date)
                    if is_preview_subject(title) and not extract_planned_date(title+' '+detail,date):
                        successful=False;SOURCE_ERRORS.append('planned_date/'+t+'/'+date+':unavailable')
                    out.append(dict(ticker=t,name=name,date=date,time=clock,subject=title,raw={'說明':detail},source_url=url))
                if not dated: raise ValueError('no dated announcement rows parsed')
                ok=True;break
            except Exception as exc: last_error=type(exc).__name__+':'+str(exc)[:120]
        label=cursor.isoformat()+'~'+end.isoformat()
        SCAN_STATUS[label]='ok' if ok else 'failed'
        if not ok:
            successful=False;SOURCE_ERRORS.append('announcement_scan/'+label+':'+last_error)
        cursor=end+timedelta(days=1)
    if successful: state['through']=today.isoformat()
    state['attempted_at']=now_tpe().isoformat(timespec='minutes');state['coverage']=dict(SCAN_STATUS)
    save_json(state_path,state)
    return out


def official_announcement_ytd(text, period):
    """Extract only same-year 1/1-to-quarter-end board-announcement YTD.

    MOPS uses e.g. "1月1日累計至本期止營業毛利(毛損)(仟元):...".
    Do not treat the values as a single quarter or mix EPS units with NTD 1,000s.
    """
    raw=unicodedata.normalize('NFKC', html.unescape(str(text or '')))
    raw=re.sub(r'\s+', ' ', raw).replace('臺','台')
    q=int(period[-1]); ending=f'{3*q:02d}'
    # A 1/1~9/30 narrative in the current Q3 release is unambiguously YTD.
    range_match=re.search(r'(?:1月1日|01/01|1/1)(?:累計至本期止|累計至本期|起至|[-~～至])',raw)
    if not range_match or not ('累計' in raw or ending+'/30' in raw):
        return {}
    def take(label):
        # Use only explicitly cumulative labelled financial rows, with a unit.
        pat=(r'(?:1月1日)?累計至本期止'+label+
             r'(?:\([^)]*\))*\(?(?:仟|千)元\)?[:：]([+\-]?[\d,]+(?:\.\d+)?|\([\d,]+(?:\.\d+)?\))')
        values={num(m.group(1)) for m in re.finditer(pat,raw)}
        values.discard(None)
        return next(iter(values)) if len(values)==1 else None
    rev=take(r'(?:合併)?營業收入(?:淨額)?')
    gross=take(r'(?:合併)?營業毛利(?:\(毛損\))?')
    return {k:v for k,v in (('cum_revenue',rev),('cum_gross',gross)) if v is not None}


def event_cumulative(x, period):
    text=announcement_text(x)
    # Board-result announcements explicitly report YTD, not single-quarter values
    if not re.search(r'累計',text): return None
    def find(labels):
        for label in labels:
            m=re.search(label+r'\s*(?:[（(][^）)]*[）)])?\s*[:：]\s*([+-]?[\d,]+(?:\.\d+)?|[（(]\s*[\d,]+(?:\.\d+)?\s*[）)])',text)
            if m: return num(m.group(1))
        return None
    eps=find([r'(?:截至本期止)?累計基本每股盈餘(?:[（(]損失[）)])?',r'基本每股盈餘(?:[（(]損失[）)])?'])
    revenue=find([r'(?:報導期間)?累計營業收入',r'營業收入'])
    gross=find([r'(?:報導期間)?累計營業毛利(?:[（(]毛損[）)])?',r'營業毛利(?:[（(]毛損[）)])?'])
    if not re.search(r"(?:單位.{0,8}[千仟]元|營業收入.{0,12}[千仟]元)",text):
        revenue=gross=None
    official=official_announcement_ytd(text,period)
    if official.get('cum_revenue') is not None: revenue=official['cum_revenue']
    if official.get('cum_gross') is not None: gross=official['cum_gross']
    if eps is None and revenue is None: return None
    opm_fact = None
    try:
        from quarterly_opm import announcement_fact
        opm_fact = announcement_fact(text, str(x['ticker']), period,
                                     x.get('source_url', ''), x.get('market'),
                                     trusted_company=True)
    except Exception as exc:
        print('Announcement OPM pending:', x.get('ticker'), period, type(exc).__name__, flush=True)
    return dict(ticker=x['ticker'],period=period,market=x.get('market',''),cum_eps=eps,cum_revenue=revenue,cum_gross=gross,source='board_announcement',source_url=x.get('source_url',''),opm_ytd_fact=opm_fact)


def closed_dates(year):
    key=str(year)
    cached=load_json(DATA/'earnings_calendar.json',{'years':{}})
    try:
        payload=get_json(f'https://www.twse.com.tw/rwd/zh/holidaySchedule/holidaySchedule?response=json&queryYear={year-1911}',timeout=30)
        if str(payload.get('date',''))[:4]!=key or not payload.get('data'): raise ValueError('calendar year mismatch')
        dates=[]
        for row in payload['data']:
            if re.search(r'開始交易|最後交易',str(row[1])): continue
            dates.append(row[0])
        cached.setdefault('years',{})[key]=dates;save_json(DATA/'earnings_calendar.json',cached)
        return set(dates)
    except Exception:
        if key in cached.get('years',{}): return set(cached['years'][key])
        return None


def expiry_date(publish_date, calendars):
    day=datetime.strptime(publish_date,'%Y-%m-%d').date();count=0
    for _ in range(40):
        day+=timedelta(days=1)
        if day.year not in calendars: calendars[day.year]=closed_dates(day.year)
        closed=calendars[day.year]
        if closed is None: return None  # Never assume public holidays are trading days
        if day.weekday()<5 and day.isoformat() not in closed:
            count+=1
            if count==1: return day.isoformat()
    return None


def current_reporting_period(now):
    # now is supplied in Asia/Taipei by the existing runner.
    return f"{now.year-1}-Q4" if now.month <= 3 else f"{now.year}-Q{(now.month-1)//3}"


def report_visible(event, now, calendars):
    event.pop('expires_at', None)
    event['retention_status'] = 'reporting_quarter'
    return (event.get('period') == current_reporting_period(now)
            and bool(event.get('publish_date'))
            and event['publish_date'] <= now.date().isoformat())


def save_financial_history(by):
    save_json(HISTORY,{'version':VERSION,'updated_at':now_tpe().isoformat(timespec='minutes'),'rows':sorted(by.values(),key=lambda x:(x['period'],x['ticker']))})


def notify_earnings(upcoming, reports, now, source_incomplete=False, previous_reports=None):
    """Notify first same-day releases only. All backfills remain silent."""
    if os.getenv('OPM_BACKFILL_ONLY', '').strip().lower() in ('1', 'true', 'yes'):
        return
    state=load_json(SENT,{'ids':[]})
    sent=set(state.get('ids',[]))
    snapshots=dict(state.get('report_metrics',{}))
    base_fields=('eps','prev_eps','gross_margin','prev_gross_margin')
    opm_fields=('operating_margin','prev_operating_margin')
    fields=base_fields+opm_fields
    opm_data=load_json(DATA/'quarterly_opm.json',{})
    opm_metrics=opm_data.get('metrics',{}) if opm_data.get('schema')==1 else {}
    def with_opm(row):
        result=dict(row)
        period=row.get('period')
        prior_period=row.get('prev_period') or (previous(period) if period else None)
        for field,quarter in (('operating_margin',period),('prev_operating_margin',prior_period)):
            metric=opm_metrics.get(f"{row.get('ticker')}|{quarter}",{})
            if metric.get('value') is not None:
                result[field]=metric['value']
        return result
    def report_key(x):return f"report|{x['ticker']}|{x['period']}|{x['publish_date']}"
    # Seed previously delivered snapshots before the new data overwrites the old feed.
    for x in previous_reports or []:
        if not all(x.get(k) for k in ('ticker','period','publish_date')):continue
        key=report_key(x)
        if key in sent and key not in snapshots:
            snapshots[key]={k:x.get(k) for k in fields}
    def checkpoint():
        save_json(SENT,{**state,'updated_at':now.isoformat(timespec='minutes'),
                        'ids':sorted(sent),'report_metrics':snapshots})
    def deliver_batch(keys, title, entries, *, compact=False, max_entries=None):
        if not entries:
            return True
        ok = send_digest(
            os.getenv('TELEGRAM_BOT_TOKEN', '').strip(),
            os.getenv('TELEGRAM_CHAT_ID', '').strip(),
            title, entries,
            'https://morris199786.github.io/tw-market-monitor/?page=selfReports',
            max_entries=(max_entries if max_entries is not None else (1000 if compact else 10)), compact=compact,
        )
        if ok:
            sent.update(keys)
            checkpoint()
        return ok

    today=now.date().isoformat()
    digest_key='morning|'+today
    # First run at/after 08:30; allow delayed Actions / retry until market close
    minute=now.hour*60+now.minute
    if 510 <= minute < 810 and digest_key not in sent:
        due=sorted([x for x in upcoming if x.get('planned_date')==today],key=lambda x:(x['ticker'],x['period']))
        # No empty messages. Incomplete sources are not interpreted as no announcements
        if due:
            remaining=[x for x in due if f"morning-item|{today}|{x['ticker']}|{x['period']}" not in sent]
            entries=[f"• {x['name']} {x['ticker']}" for x in remaining]
            keys=[f"morning-item|{today}|{x['ticker']}|{x['period']}" for x in remaining]
            title=f'📅 今日預計開財報｜{today}｜共 {len(due)} 家公司'
            if deliver_batch(keys, title, entries, compact=True):
                sent.add(digest_key)
                checkpoint()
        elif not source_incomplete:
            sent.add(digest_key);checkpoint()

    report_keys=[]
    report_entries=[]
    delivered_snapshots={}
    for original in reports:
        x=with_opm(original)
        published=x.get('publish_date') or ''
        # A historical report is data recovery, never a new announcement.
        if published!=today:continue
        key=report_key(x)
        already=(key in sent or any(i.startswith(f"report|{x['ticker']}|{x['period']}|") for i in sent))
        # A previously delivered report stays silent even when EPS, GM or OPM
        # changes from missing to available. Keep successful-send IDs unchanged.
        if already:continue
        delivery_key=key
        if delivery_key in sent or delivery_key in report_keys or all(x.get(k) is None for k in ('gross_margin','eps')):continue
        text=(f"📊 {x['name']} {x['ticker']}｜財報公布\n"
              f"本季 {x['period']}\n毛利率：{f(x['gross_margin'],'%')}\n營業利益率（OPM）：{f(x.get('operating_margin'),'%')}\nEPS：{f(x['eps'],' 元')}\n\n"
              f"上一季 {x['prev_period']}\n毛利率：{f(x['prev_gross_margin'],'%')}\n營業利益率（OPM）：{f(x.get('prev_operating_margin'),'%')}\nEPS：{f(x['prev_eps'],' 元')}")
        if x.get('source') == 'news_backup':
            text+='\n來源：當日新聞備援（非官方公告事件）'
        # Telegram links: preserve both distinct sources, but show identical URLs once.
        if x.get('eps_news_source'):
            text+='\nEPS 來源：新聞備援｜'+x['eps_news_source'].get('source_label','')
        _telegram_source_urls = [
            (x.get('eps_news_source') or {}).get('source_url'),
            x.get('source_url'),
        ]
        for _telegram_source_url in dict.fromkeys(
            url for url in _telegram_source_urls if url
        ):
            text+='\n'+_telegram_source_url
        if x.get('release_type')=='issuer_conference': text+='\n來源：公司官方法說資料（非核閱報告）'
        report_keys.append(delivery_key)
        report_entries.append(text)
        delivered_snapshots[key]={k:x.get(k) for k in fields}
    if deliver_batch(report_keys, f'📊 財報公布｜{today}｜{len(report_entries)} 筆', report_entries, max_entries=1000):
        snapshots.update(delivered_snapshots)
    checkpoint()


# Company IR adapters supplement MOPS board announcements. Values are NEVER seeded
# from news or inferred from a scheduled meeting alone.
class IRTableParser(HTMLParser):
    def __init__(self):
        super().__init__(); self.rows=[]; self.row=None; self.depth=0
    def handle_starttag(self, tag, attrs):
        if tag=='tr':
            if self.row is None: self.row={'text':[], 'links':[]}
            self.depth+=1
        if self.row is not None and tag=='a':
            href=dict(attrs).get('href','')
            if href: self.row['links'].append(href)
    def handle_data(self, data):
        if self.row is not None: self.row['text'].append(data)
    def handle_endtag(self, tag):
        if tag=='tr' and self.row is not None:
            self.depth-=1
            if self.depth==0:
                self.row['text']=clean(' '.join(self.row['text']))
                self.rows.append(self.row); self.row=None


def ir_meeting_date(text, year):
    match=re.search(r'(20\d{2})[/-](\d{1,2})[/-](\d{1,2})',text)
    if match:
        try: return datetime(*map(int,match.groups())).date().isoformat()
        except ValueError: return None
    match=re.search(r'(\d{1,2}|[一二三四五六七八九十]{1,3})月(\d{1,2}|[一二三四五六七八九十]{1,3})日',text)
    if not match: return None
    def integer(s):
        if s.isdigit(): return int(s)
        digits={c:i for i,c in enumerate('零一二三四五六七八九')}
        if '十' in s:
            a,b=s.split('十'); return (digits.get(a,1)*10)+digits.get(b,0)
        return digits.get(s,0)
    try: return datetime(year,integer(match[1]),integer(match[2])).date().isoformat()
    except ValueError: return None


def ir_meeting_clock(text):
    m=re.search(r'(?:下午|上午)?\s*(\d{1,2})[:：](\d{2})',text)
    if m:
        hour,minute=map(int,m.groups())
        if '下午' in m[0] and hour<12: hour+=12
        if '上午' in m[0] and hour==12: hour=0
        if hour<24 and minute<60: return f'{hour:02d}:{minute:02d}:00'
    # Official Chinese calendar wording, e.g. 下午兩點三十分
    m=re.search(r'(上午|下午)([一二兩三四五六七八九十]+)點([一二三四五六七八九十]+分|半|整)?',text)
    if not m: return None
    def integer(value):
        value=value.replace('兩','二'); digits={c:i for i,c in enumerate('零一二三四五六七八九')}
        if '十' in value:
            a,b=value.split('十'); return digits.get(a,1)*10+digits.get(b,0)
        return digits.get(value,0)
    hour=integer(m[2]);minute=30 if m[3]=='半' else integer((m[3] or '').removesuffix('分'))
    if m[1]=='下午' and hour<12: hour+=12
    if m[1]=='上午' and hour==12: hour=0
    return f'{hour:02d}:{minute:02d}:00' if hour<24 and minute<60 else None


def ir_quarter_headers(line):
    # Only explicit single-quarter column headers, never 9M/YTD/annual headings
    pattern=r'(?<!\w)(?:(20\d{2})\s*[-/]?\s*Q([1-4])|([1-4])Q\s*(20\d{2}|\d{2})|Q([1-4])\s*(20\d{2}))(?!\w)'
    result=[]
    for m in re.finditer(pattern,line,re.I):
        if m[1]: year,q=int(m[1]),int(m[2])
        elif m[3]: year,q=int(m[4]),int(m[3]); year+=2000 if year<100 else 0
        else: year,q=int(m[6]),int(m[5])
        result.append(f'{year}-Q{q}')
    return result


def ir_pdf_metrics(pages):
    # Fail closed if headers/values cannot be aligned. Reject estimates/outlook.
    metrics={}
    if not re.search(r'Largan|大立光','\n'.join(pages),re.I): return {}
    for page in pages:
        if re.search(r'forecast|guidance|預估|預測',page,re.I): continue
        headers=[]
        for line in page.splitlines():
            found=ir_quarter_headers(line)
            if found:
                headers=[] if re.search(r'forecast|estimate|guidance|預估|預測',line,re.I) else found
                continue
            if not headers: continue
            field=None; values=[]
            if re.search(r'gross\s*(?:profit\s*)?margin|毛利率',line,re.I):
                field='gross_margin'
                values=[num(v) for v in re.findall(r'([+-]?\d+(?:\.\d+)?)\s*%',line)]
            elif re.search(r'net\s+revenue|gross\s+profit|營業收入|營業毛利',line,re.I):
                field='revenue' if re.search(r'net\s+revenue|營業收入',line,re.I) else 'gross'
                tail=re.split(r'net\s+revenue|gross\s+profit|營業收入|營業毛利',line,flags=re.I,maxsplit=1)[-1]
                tail=re.sub(r'[+-]?[\d,.]+\s*%', '',tail)
                values=[num(v) for v in re.findall(r'\(?[+-]?\d[\d,]*(?:\.\d+)?\)?',tail)]
            elif re.search(r'\bEPS\b|earnings\s+per\s+share|每股盈餘',line,re.I) and not re.search(r'diluted|稀釋',line,re.I):
                field='eps'
                tail=re.split(r'\bEPS\b|earnings\s+per\s+share|每股盈餘',line,flags=re.I,maxsplit=1)[-1]
                values=[num(v) for v in re.findall(r'(?<![\w.])\(?[+-]?\d+(?:\.\d+)?\)?(?![\w.%])',tail)]
            if not field or len(values)!=len(headers) or len(set(headers))!=len(headers): continue
            for period,value in zip(headers,values):
                if value is None or (field=='gross_margin' and not -100<=value<=100): continue
                existing=metrics.setdefault(period,{})
                if field in existing and abs(existing[field]-value)>0.02:
                    raise ValueError('conflicting single-quarter PDF values: '+period+'/'+field)
                existing[field]=value
    for values in metrics.values():
        if 'gross_margin' not in values and values.get('revenue',0)>0 and 'gross' in values:
            values['gross_margin']=values['gross']/values['revenue']*100
    return {p:{k:v[k] for k in ('eps','gross_margin')} for p,v in metrics.items() if all(k in v for k in ('eps','gross_margin'))}


def largan_ir_events(universe, now):
    """Discover dated releases and PDFs from the issuer; no guessed file IDs/URLs."""
    if '3008' not in universe: return [],[]
    from urllib.parse import urljoin, urlparse, unquote
    from io import BytesIO
    url='https://www.largan.com.tw/tw/investor/shareholder'
    upcoming=[]; released=[]
    try:
        response=S.get(url,timeout=(10,25)); response.raise_for_status(); response.encoding='utf-8'
        page=response.text
        # The initial shareholder page is not the conference list; use its own AJAX endpoint.
        if 'investor/shareholder/ajax/data1' in page:
            response=S.get(url+'/ajax/data1',params={'class_id':'1','year':str(now.year)},
                           headers={'Referer':url,'X-Requested-With':'XMLHttpRequest'},timeout=(10,25))
            response.raise_for_status()
            page=response.json().get('html','')
        parser=IRTableParser();parser.feed(page)
        rows=[r for r in parser.rows if re.search(r'法說|conference|results',r['text'],re.I)]
        if not rows: raise ValueError('IR calendar rows unavailable')
        today=now.date().isoformat()
        for row in rows:
            period=period_from_text(row['text'])
            if not period: continue
            date=ir_meeting_date(row['text'],int(period[:4]))
            if not date: continue
            if date < (now.date()-timedelta(days=14)).isoformat(): continue
            event=dict(ticker='3008',name=universe['3008'],period=period,subject=row['text'],source_url=url,release_type='issuer_conference',source_label='公司官方法說資料')
            if date>=today:
                upcoming.append({**event,'planned_date':date,'announcement_date':None})
            if date>today: continue
            clock=ir_meeting_clock(row['text'])
            # No assumption about the call time when the calendar does not specify it
            if date==today and (not clock or now.strftime('%H:%M:%S')<clock): continue
            candidates=[]
            for link in row['links']:
                absolute=urljoin(url,link)
                if urlparse(absolute).hostname!='www.largan.com.tw': continue
                if re.search(r'\.pdf(?:\?|$)|tool-download',absolute,re.I) and not re.search(r'audio|video|錄音|影音',unquote(absolute),re.I):
                    if absolute not in candidates: candidates.append(absolute)
            if not candidates:
                SOURCE_ERRORS.append('issuer_ir/3008/'+period+':no_PDF_links'); continue
            found={};sources=[];conflict=False
            for link in candidates[:3]:
                try:
                    from pypdf import PdfReader
                    doc=S.get(link,timeout=(10,25)); doc.raise_for_status()
                    if not doc.content.startswith(b'%PDF') or len(doc.content)>20_000_000: raise ValueError('not a supported PDF')
                    reader=PdfReader(BytesIO(doc.content))
                    if len(reader.pages)>60: raise ValueError('PDF exceeds page budget')
                    values=ir_pdf_metrics([p.extract_text(extraction_mode='layout') or '' for p in reader.pages])
                    if period in values:
                        for p,v in values.items():
                            if p in found and any(abs(found[p][k]-v[k])>0.02 for k in v):
                                conflict=True;raise ValueError('conflicting PDFs')
                            found[p]=v
                        sources.append(link)
                except Exception as exc:
                    SOURCE_ERRORS.append('issuer_pdf/3008/'+period+':'+type(exc).__name__)
            if conflict or period not in found:
                SOURCE_ERRORS.append('issuer_ir/3008/'+period+':single_quarter_metrics_unavailable');continue
            released.append({**event,'publish_date':date,'publish_time':clock or '','source_url':sources[0],'released_metrics':found,'official_sources':sources})
    except Exception as exc:
        SOURCE_ERRORS.append('issuer_ir/3008:'+type(exc).__name__)
    return upcoming,released


def targeted_scheduled_announcements(schedule, news, universe, now):
    """Additive official recovery when bulk feeds missed a scheduled release.

    Only due roster companies are queried. A returned detail must identify the
    company, announcement date and fiscal quarter before entering normal parsing.
    No synthetic sequence numbers, financial values or notification writes.
    """
    from update_self_reports import parse_rows, extract_detail_params, mops_headers
    from concurrent.futures import ThreadPoolExecutor
    today = now.date()
    cutoff = (today-timedelta(days=14)).isoformat()
    found = {(x.get('ticker'), period_from_text(x.get('subject','')))
             for x in news if is_quarterly_release(x.get('subject',''), announcement_text(x))
             and clean(str(x.get('raw',{}).get('說明','')))}
    targets = {}
    for row in schedule:
        ticker, period, planned = row.get('ticker'), row.get('period'), row.get('planned_date','')
        if ticker not in universe or not cutoff <= planned <= today.isoformat(): continue
        if not re.fullmatch(r'20\d{2}-Q[1-4]',str(period)): continue
        if (ticker,period) in found and not row.get('force_margin_recovery'): continue
        targets[(ticker,period)] = (ticker,period,planned)

    def query(target):
        ticker, expected, planned = target
        # Use a private session per worker; never share mutable Session state.
        import requests
        session = requests.Session()
        errors = []; recovered = []
        try:
            for base in ('https://mopsov.twse.com.tw','https://mops.twse.com.tw'):
                try:
                    # The scheduled day can precede today; query each relevant
                    # month so late retries still retrieve the missed release.
                    cursor = datetime.strptime(planned,'%Y-%m-%d').date()
                    while cursor <= today:
                        import calendar
                        end=min(today,cursor.replace(day=calendar.monthrange(cursor.year,cursor.month)[1]))
                        payload=dict(firstin='1',step='1',off='1',TYPEK='all',
                            year=str(cursor.year-1911),month=str(cursor.month),
                            b_date=str(cursor.day),e_date=str(end.day),
                            co_id=ticker,queryName='co_id',keyword4='')
                        response=session.post(base+'/mops/web/ajax_t05st01',data=payload,headers=mops_headers(),timeout=(4,10))
                        response.raise_for_status();response.encoding='utf-8'
                        page=response.text
                        if re.search(r'查無資料|查無所需資料',page):
                            cursor=end+timedelta(days=1);continue
                        if not ('主旨' in page and ('發言日期' in page or '公司代號' in page)):
                            raise ValueError('announcement schema unavailable')
                        for row in parse_rows(page):
                            match=re.match(r'\s*(\d{4})\s+(.*?)\s+((?:\d{3}|20\d{2})/\d{1,2}/\d{1,2})\s+(\d{1,2}:\d{2}:\d{2})\s+(.+)',row['text'])
                            if not match: continue
                            code,name,day,clock,title=match.groups()
                            iso=roc_date(day)
                            if code != ticker or not planned <= iso <= today.isoformat(): continue
                            if not is_result_candidate(title) or period_from_text(title)!=expected: continue
                            params=extract_detail_params(row['attrs'],ticker,iso,clock)
                            if not re.fullmatch(r'\d+',str(params.get('seq_no',''))):
                                errors.append('missing_sequence');continue
                            dp=dict(firstin='true',TYPEK='all',step='1',COMPANY_ID=ticker,
                                    SPOKE_DATE=iso.replace('-',''),SPOKE_TIME=clock.replace(':',''),SEQ_NO=params['seq_no'])
                            if params.get('skey'): dp['skey']=params['skey']
                            detail=session.post(base+'/mops/web/ajax_t05sr01_1',data=dp,headers=mops_headers(),timeout=(4,10))
                            detail.raise_for_status();detail.encoding='utf-8'
                            body=re.sub(r'<script\b[^>]*>.*?</script>','',detail.text,flags=re.S|re.I)
                            body=clean(re.sub('<[^>]+>',' ',body))
                            if not re.search(r'(?<!\d)'+re.escape(ticker)+r'(?!\d)',body): raise ValueError('detail company mismatch')
                            if not any(roc_date(d)==iso for d in re.findall(r'(?:\d{3}|20\d{2})/\d{1,2}/\d{1,2}',body)):
                                raise ValueError('detail date mismatch')
                            if period_from_text(body)!=expected: raise ValueError('detail period mismatch')
                            if not re.search(r'每股.*(?:盈餘|純益)|營業收入|營業毛利',body): raise ValueError('detail metrics missing')
                            if not is_quarterly_release(title,body): continue
                            recovered.append(dict(ticker=ticker,name=name,date=iso,time=clock,
                                subject=title,raw={'說明':body},source_url=base+'/mops/web/ajax_t05sr01_1?'+urlencode(dp)))
                        cursor=end+timedelta(days=1)
                    if recovered: break
                except Exception as exc:
                    errors.append(type(exc).__name__+':'+str(exc)[:100])
        finally:
            session.close()
        return ticker, expected, recovered, errors

    out=[]
    # Bounded concurrency limits load; requests have finite connection/read timeouts.
    with ThreadPoolExecutor(max_workers=3) as pool:
        for ticker,period,rows,errors in pool.map(query,targets.values()):
            out.extend(rows)
            status='recovered' if rows else ('failed' if errors else 'not_found')
            print('MOPS targeted:',ticker,period,status,'rows',len(rows),flush=True)
            if errors and not rows:
                SOURCE_ERRORS.append('targeted_mops/'+ticker+'/'+period+':'+(';'.join(errors))[:250])
    return out


def main():
    SOURCE_ERRORS.clear()
    save_json(DATA/'earnings_calendar.json',load_json(DATA/'earnings_calendar.json',{'years':{}}))
    now=now_tpe();today=now.date().isoformat();uni=fetch_universe()
    if not uni: SOURCE_ERRORS.append('company_universe:unavailable')
    old=load_json(OUT,{'upcoming':[],'reports':[]})
    # Persist all future events, independent of this week's view
    event_history=load_json(DATA/'quarterly_earnings_events.json',old)
    # Recovery seed contains only previously captured announcement events.
    # Live records override the seed; never replace current data with a snapshot.
    seed=load_json(DATA/'quarterly_earnings_recovered.json',{'reports':[]})
    merged_events={}
    for row in seed.get('reports',[])+old.get('reports',[])+event_history.get('reports',[]):
        if invalid_quarterly_news(row):
            continue
        merged_events[(row.get('ticker'),row.get('period'))]=dict(row)
    event_history={**event_history,'reports':list(merged_events.values())}
    news=fetch_news()+historical_mops_news()+daily_mops_news()+cached_official_announcements(now)
    board_rows, board_errors, board_successes = fetch_board_schedule(now.date())
    recovery_roster = board_rows + old.get('expected_roster',[]) + event_history.get('upcoming',[])
    completed_keys = {(r.get('ticker'), r.get('period'))
                      for r in event_history.get('reports',[])
                      if r.get('eps') is not None and r.get('gross_margin') is not None
                      and valid_cached_earnings_report(r) and not invalid_quarterly_news(r)}
    recovery_roster = [r for r in recovery_roster
                       if (r.get('ticker'),r.get('period')) not in completed_keys]
    # A news-backed EPS does not mean the official gross margin was retrieved.
    # Revisit recently published, incomplete reports even after they leave the
    # board/upcoming roster. Keep the targeted 14-day bound and verify the
    # ticker, quarter and announcement date in targeted_scheduled_announcements.
    margin_recovery = []
    cutoff_date = (now.date() - timedelta(days=14)).isoformat()
    for report in event_history.get('reports', []):
        ticker, period = report.get('ticker'), report.get('period')
        published = report.get('publish_date') or report.get('official_announcement_date') or ''
        if ((ticker, period) in completed_keys or ticker not in uni or
                not re.fullmatch(r'20\d{2}-Q[1-4]', str(period)) or
                not cutoff_date <= published <= today or
                report.get('eps') is None or report.get('gross_margin') is not None or
                not valid_cached_earnings_report(report)):
            continue
        margin_recovery.append({'ticker': ticker, 'period': period,
                                'planned_date': published, 'force_margin_recovery': True})
    # Deduplicate per ticker/period; prefer forced recovery so a cached news
    # announcement cannot suppress the official detail query.
    recovery_targets = {}
    for row in recovery_roster + margin_recovery:
        key = (row.get('ticker'), row.get('period'))
        if key not in recovery_targets or row.get('force_margin_recovery'):
            recovery_targets[key] = row
    print('MOPS missing-margin recovery targets:',
          [(r['ticker'], r['period']) for r in margin_recovery], flush=True)
    news += targeted_scheduled_announcements(list(recovery_targets.values()), news, uni, now)
    by=merge_history(financial_snapshot());upcoming={};events={};calendars={}
    ir_upcoming,ir_reports=largan_ir_events(uni,now)
    for x in event_history.get('upcoming',[]):
        if x.get('ticker') in uni and x.get('planned_date','')>=today: upcoming[(x['ticker'],x['period'])]=x
    for x in event_history.get('reports',[]):
        if x.get('ticker') in uni and x.get('publish_date') and valid_cached_earnings_report(x) and report_visible(x,now,calendars): events[(x['ticker'],x['period'])]=x
    for x in news:
        if not x.get('date') or x['ticker'] not in uni: continue
        text=announcement_text(x);subject=x['subject']
        if not x.get('source_url'):
            x['source_url']='https://mops.twse.com.tw/mops/web/t05st01?'+urlencode({'co_id':x['ticker'],'year':str(int(x['date'][:4])-1911)})
        if is_preview_subject(subject):
            date=extract_planned_date(text,x['date']);period=period_from_text(subject)
            if not period: period=period_from_text(text)
            if date and period and date>=today:
                upcoming[(x['ticker'],period)]=dict(ticker=x['ticker'],name=uni.get(x['ticker']) or x['name'],period=period,planned_date=date,announcement_date=x['date'],subject=subject,source_url=x.get('source_url',''))
        elif is_quarterly_release(subject,text):
            period=period_from_text(subject) or period_from_text(text)
            if not period: continue
            event=dict(ticker=x['ticker'],name=uni.get(x['ticker']) or x['name'],period=period,publish_date=x['date'],publish_time=x.get('time',''),subject=subject,source_url=x.get('source_url',''))
            if report_visible(event,now,calendars):
                values=direct_quarter_metrics(text,period)
                values.update(announcement_period_metrics(text,period))
                values.update(mops_parallel_quarter_metrics(text,period))
                # Additive fallback: never overwrite any existing official EPS.
                if values.get('eps') is None:
                    values.update(explicit_date_range_quarter_eps(text,period))
                # Additive fallback: never overwrite a previously parsed margin.
                if values.get('gross_margin') is None:
                    values.update(explicit_quarter_gross_margin(text,period))
                if values.get('gross_margin') is None:
                    values.update(supplementary_quarter_margin(text,period))
                # Additive only: retain all existing EPS/margin decisions.
                if values.get('gross_margin') is None:
                    values.update(mops_airtac_parallel_margin_fallback(text, period))
                for field,value in narrative_metrics(text,period).items():
                    values.setdefault(field,value)
                if values: event['released_metrics']={period:values}
                event['release_type']='quarterly_preliminary' if re.search(r'自結|自行結算|未經.*核閱',subject) else 'financial_report'
                event['source_label']='公開資訊觀測站'
                event['source']='mops_official'
                event['official_announcement_date']=x['date']
                existing=events.get((x['ticker'],period),{})
                merged={**existing.get('released_metrics',{})}
                for p,v in event.get('released_metrics',{}).items(): merged[p]={**merged.get(p,{}),**v}
                event['released_metrics']=merged
                events[(x['ticker'],period)]={**existing,**event}
                row=event_cumulative(x,period)
                table_values=cumulative_table(text,period)
                if table_values:
                    row=row or dict(ticker=x['ticker'],period=period,source='board_announcement',source_url=x.get('source_url',''))
                    for field,value in table_values.items():
                        if row.get(field) is None: row[field]=value
                if row:
                    prev=by.get((x['ticker'],period),{})
                    by[(x['ticker'],period)]={**prev,**{k:v for k,v in row.items() if v is not None}}
    # Official MOPS t170sb01 is authoritative for expected board dates.
    # Existing announcements and IR dates above remain fallbacks when a
    # company is missing from the official schedule or an API call fails.
    for error in board_errors:
        SOURCE_ERRORS.append('mops_board_schedule:' + error)
    for row in board_rows:
        if row['ticker'] not in uni or row['planned_date'] < today:
            continue
        row = dict(row)
        row['name'] = uni[row['ticker']]
        upcoming[(row['ticker'], row['period'])] = row
    print('MOPS board schedule:', len(board_rows), 'records;',
          ', '.join(board_successes), 'errors:', len(board_errors), flush=True)
    for x in ir_upcoming:
        upcoming.setdefault((x['ticker'],x['period']),x)
    for x in ir_reports:
        key=(x['ticker'],x['period'])
        if report_visible(x,now,calendars):
            if key in events:
                events[key].update(released_metrics=x['released_metrics'],official_sources=x['official_sources'])
            else: events[key]=x
    news_eps = {(x['ticker'],x['period']):x for x in current_items('quarterly',now) if x['ticker'] in uni}
    for key,x in news_eps.items():
        if key not in events and report_visible(x,now,calendars):
            events[key] = dict(x, released_metrics={})
    # Fill missing margin in already-cached MOPS announcements. A new parser
    # cannot help if the release is not returned by today's announcement scan.
    for key, event in events.items():
        period=event.get('period')
        if not period or event.get('source') != 'mops_official':
            continue
        released=event.get('released_metrics', {}).get(period, {})
        if all(released.get(k) is not None for k in ('eps','gross_margin')):
            continue
        recovered=recover_pending_mops_margin(event)
        if recovered:
            cumulative=recovered.pop('_official_ytd',{})
            if cumulative:
                old_row=by.get((event['ticker'],period),{})
                by[(event['ticker'],period)]={**old_row,**cumulative,
                    'ticker':event['ticker'],'period':period,'source':'board_announcement',
                    'source_url':event.get('source_url','')}
                print('MOPS official YTD recovered:',event['ticker'],period,cumulative,flush=True)
            if recovered:
                event.setdefault('released_metrics', {}).setdefault(period, {}).update(recovered)
                print('MOPS margin recovered:', event.get('ticker'), period, recovered, flush=True)
    # Additive EPS recovery for cached official announcements with an explicit
    # single-quarter date range. No changes to the original margin recovery.
    for key, event in events.items():
        period = event.get('period')
        if not period or event.get('source') != 'mops_official':
            continue
        if event.get('released_metrics', {}).get(period, {}).get('eps') is not None:
            continue
        # Existing official cache can contain the detail; no network request
        # or synthetic values are used in this conservative fallback.
        raw_detail = event.get('detail') or event.get('raw_detail') or ''
        if raw_detail:
            recovered_eps = explicit_date_range_quarter_eps(raw_detail, period)
            if recovered_eps:
                event.setdefault('released_metrics', {}).setdefault(period, {}).update(recovered_eps)
    # Both current and prior quarter need their preceding YTD period
    periods=set()
    for x in list(upcoming.values())+list(events.values()):
        p=x['period']; periods.add(previous(p))
        if int(previous(p)[-1])>1: periods.add(previous(previous(p)))
        if (x['ticker'],p) in events: periods.add(p)
    targets={p:set() for p in periods}
    for x in list(upcoming.values())+list(events.values()):
        required=[previous(x['period'])]
        if int(required[0][-1])>1: required.append(previous(required[0]))
        if (x['ticker'],x['period']) in events: required.append(x['period'])
        for p in required: targets.setdefault(p,set()).add(x['ticker'])
    errors=backfill_history(by,set(targets),targets)
    backfill_quarter_facts(by,events,upcoming)
    save_financial_history(by)
    events = {key: x for key, x in events.items() if not invalid_quarterly_news(x)}
    planned_before_release = list(upcoming.values())
    # Drop only cached attention links before recomputing EPS; a new direct
    # filing or a conflict can make yesterday's attribution obsolete.
    for x in list(events.values()) + planned_before_release:
        for prefix in ('', 'prev_'):
            if x.get(prefix+'eps_basis') == 'attention_single_quarter':
                x.pop(prefix+'eps_source_url', None)
    for key,x in events.items():
        cur=single_metrics(by,x['ticker'],x['period']);prevp=previous(x['period']);prev=single_metrics(by,x['ticker'],prevp)
        verified=x.get('released_metrics',{})
        if x['period'] in verified:
            cur.update({k:v for k,v in verified[x['period']].items() if v is not None})
            if verified[x['period']].get('eps') is not None: cur['eps_basis']='reported_single'
        if prevp in verified:
            prev.update({k:v for k,v in verified[prevp].items() if v is not None})
            if verified[prevp].get('eps') is not None: prev['eps_basis']='reported_single'
        for period, dest in ((x['period'],cur),(prevp,prev)):
            facts = by.get((x['ticker'],period),{}).get('official_quarter_facts',{})
            dest.update({k:v for k,v in facts.items() if k in ('eps','gross_margin') and v is not None})
            if facts.get('eps') is not None:
                dest['eps_basis']='reported_single'
        fallback = news_eps.get(key)
        if not fallback and x.get('source') == 'news_backup':
            fallback = dict(sanitize_news_margin(x) or {})
            if x.get('eps_basis') != 'news_reported_single':
                fallback.pop('eps',None)
        # Rebuild news-margin provenance only from the validated fallback below.
        for field in ('gross_margin_news_source', 'gross_margin_validation', 'gross_margin_source', 'gross_margin_evidence'):
            x.pop(field, None)
        x.update(eps=cur['eps'],gross_margin=cur['gross_margin'],eps_basis=cur.get('eps_basis'),prev_period=prevp,prev_eps=prev['eps'],prev_gross_margin=prev['gross_margin'],prev_eps_basis=prev.get('eps_basis'))
        if x['eps'] is None and fallback and fallback.get('eps') is not None:
            x['eps'] = fallback['eps']
            x['eps_basis'] = 'news_reported_single'
            x['eps_news_source'] = {k:fallback.get(k) for k in ('source_label','source_url','evidence')}
            x['source_label'] = 'EPS 新聞備援（其餘欄位沿用官方資料）'
        elif x['eps'] is not None:
            x.pop('eps_news_source', None)
        # Official gross margin takes precedence; RSS can fill only missing values.
        if x.get('gross_margin') is None and fallback and fallback.get('gross_margin') is not None:
            x['gross_margin'] = fallback['gross_margin']
            x['gross_margin_news_source'] = fallback.get('gross_margin_source') or {k:fallback.get(k) for k in ('source_label','source_url','gross_margin_evidence')}
            x['gross_margin_validation'] = fallback.get('gross_margin_validation')
        elif x.get('gross_margin') is not None:
            x.pop('gross_margin_news_source', None)
        # One-time verified, period-specific fallback; never replace MOPS or
        # another already validated actual margin. Retain source attribution.
        if x.get('gross_margin') is None:
            confirmed = verified_margin(x['ticker'], x['period'])
            if confirmed:
                x['gross_margin'] = confirmed['gross_margin']
                x['gross_margin_news_source'] = confirmed['gross_margin_source']
                x['gross_margin_validation'] = confirmed['gross_margin_validation']
        x['data_status']='complete' if all(x[k] is not None for k in ['eps','gross_margin','prev_eps','prev_gross_margin']) else 'pending_financial_data'
        upcoming.pop(key,None)
    for x in upcoming.values():
        pp=previous(x['period']);pm=single_metrics(by,x['ticker'],pp)
        x.update(prev_period=pp,prev_eps=pm['eps'],prev_eps_basis=pm.get('eps_basis'),prev_gross_margin=pm['gross_margin'])
    # Additional discovery for today's expected but absent/incomplete quarter.
    # Existing news collection and MOPS precedence remain unchanged.
    planned_for_news=(planned_before_release + old.get('upcoming', [])
        + event_history.get('upcoming', []) + old.get('expected_roster', [])
        + event_history.get('expected_roster', []))
    extra_news=scheduled_news(planned_for_news,events,
        {t:{'name':name} for t,name in uni.items()},now,S,parse_article,SOURCE_ERRORS)
    for key,candidate in extra_news.items():
        x=events.get(key)
        if x is None:
            x=dict(candidate,released_metrics={})
            pp=previous(x['period']);pm=single_metrics(by,x['ticker'],pp)
            x.update(prev_period=pp,prev_eps=pm['eps'],prev_eps_basis=pm.get('eps_basis'),prev_gross_margin=pm['gross_margin'])
            events[key]=x
        for field in ('eps','gross_margin'):
            if x.get(field) is None and candidate.get(field) is not None:
                x[field]=candidate[field]
                if field=='eps':
                    x['eps_basis']='news_reported_single'
                    x['eps_news_source']={k:candidate.get(k) for k in ('source_label','source_url','evidence')}
                else:
                    x['gross_margin_news_source']=candidate.get('gross_margin_source')
                    x['gross_margin_validation']=candidate.get('gross_margin_validation')
        x['data_status']='complete' if all(x.get(k) is not None for k in ('eps','gross_margin','prev_eps','prev_gross_margin')) else 'pending_financial_data'
        upcoming.pop(key,None)
    # Additive source discovery: ONLY today's explicitly scheduled companies,
    # ONLY missing margins, ONLY after an actual release. Never override MOPS.
    today_planned_keys={(str(z.get('ticker')),str(z.get('period')))
        for z in (planned_before_release + event_history.get('upcoming', []) + old.get('upcoming', [])
                  + event_history.get('expected_roster', []) + old.get('expected_roster', []))
        if z.get('planned_date') == today}
    for key,x in events.items():
        if key not in today_planned_keys or x.get('gross_margin') is not None:
            continue
        if x.get('publish_date') != today:
            continue
        candidate=today_planned_source_candidates(x['ticker'],x['name'],x['period'],today)
        if candidate:
            x['gross_margin']=candidate['gross_margin']
            x['gross_margin_news_source']=candidate['gross_margin_source']
            x['gross_margin_validation']=candidate['gross_margin_validation']
            x['data_status']='complete' if all(x.get(k) is not None for k in ('eps','gross_margin','prev_eps','prev_gross_margin')) else 'pending_financial_data'
    # Official company releases supersede stale cached MOPS/news-derived YTD
    # subtraction. Apply AFTER all merge and news fallbacks, including reports
    # populated from the old JSON, and keep the prior-quarter EPS consistent.
    for x in events.values():
        enforce_verified_quarter_eps(x, x['ticker'], x['period'])
        if x.get('prev_period'):
            prior_result = {'eps': x.get('prev_eps'), 'eps_basis': x.get('prev_eps_basis')}
            enforce_verified_quarter_eps(prior_result, x['ticker'], x['prev_period'])
            x['prev_eps'] = prior_result['eps']
            x['prev_eps_basis'] = prior_result['eps_basis']
    for x in upcoming.values():
        if x.get('prev_period'):
            prior_result = {'eps': x.get('prev_eps'), 'eps_basis': x.get('prev_eps_basis')}
            enforce_verified_quarter_eps(prior_result, x['ticker'], x['prev_period'])
            x['prev_eps'] = prior_result['eps']
            x['prev_eps_basis'] = prior_result['eps_basis']

    attention = load_json(DATA/'self_reports.json', {})
    changes = apply_attention_quarters(events.values(), upcoming.values(), attention.get('items', []))
    print('Reviewed attention quarter EPS updates:', changes, flush=True)

    # Additive late recovery: only missing fields on already published reports.
    # Existing official/news precedence and announcement/delivery keys stay intact.
    backup_diagnostics = {}
    try:
        from financial_backups import enrich_reports
        backup_diagnostics = enrich_reports(list(events.values()), ROOT, now)
        print('Missing-field backup:', backup_diagnostics, flush=True)
    except Exception as exc:
        backup_diagnostics = {'error': type(exc).__name__ + ':' + str(exc)[:200]}
        print('Missing-field backup deferred:', backup_diagnostics, flush=True)

    # Check final values AFTER every official/cache/news merge and BEFORE JSON/Telegram.
    # Do not discard valid EPS when the margin is bad.
    for x in events.values():
        for k in ('gross_margin', 'prev_gross_margin'):
            metric_period=x.get('period') if k=='gross_margin' else x.get('prev_period')
            accepted_exception=(metric_period and verified_official_over_100_margin(
                by,x.get('ticker'),metric_period,num(x.get(k)) or 0))
            if x.get(k) is not None and not valid_margin(x[k]) and not accepted_exception:
                print('Rejected invalid published gross margin:', x.get('ticker'), x.get('period'), k, x[k], flush=True)
                x[k] = None
                if k == 'gross_margin':
                    x.pop('gross_margin_news_source', None)
                    x.pop('gross_margin_validation', None)
        x['data_status']='complete' if all(x.get(k) is not None for k in ('eps','gross_margin','prev_eps','prev_gross_margin')) else 'pending_financial_data'
    # Preserve the expected-company roster even after an actual report removes
    # the company from `upcoming`.  This is display-only: it never changes
    # announcement classification, EPS values or Telegram deduplication.
    expected_roster = {}
    for row in event_history.get('expected_roster', []) + old.get('expected_roster', []):
        ticker, period, planned = str(row.get('ticker', '')), str(row.get('period', '')), str(row.get('planned_date', ''))
        if ticker and period and re.fullmatch(r'\d{4}-\d{2}-\d{2}', planned):
            expected_roster[(ticker, period, planned)] = dict(row)
    for row in planned_before_release + list(event_history.get('upcoming', [])):
        ticker, period, planned = str(row.get('ticker', '')), str(row.get('period', '')), str(row.get('planned_date', ''))
        if ticker and period and re.fullmatch(r'\d{4}-\d{2}-\d{2}', planned):
            expected_roster[(ticker, period, planned)] = {
                'ticker': ticker, 'name': row.get('name') or uni.get(ticker) or ticker,
                'period': period, 'planned_date': planned,
            }
    # Keep a bounded historical window; never fabricate dates for missing rows.
    cutoff = (now.date() - timedelta(days=120)).isoformat()
    expected_roster_rows = sorted((x for x in expected_roster.values() if x['planned_date'] >= cutoff),
                                  key=lambda x: (x['planned_date'], x['ticker'], x['period']))
    ups=sorted(upcoming.values(),key=lambda x:(x['planned_date'],x['ticker']))
    reports=sorted(events.values(),key=lambda x:(x['publish_date'],x.get('publish_time','')),reverse=True)
    result=dict(expected_roster=expected_roster_rows,universe_scope='上市上櫃科技普通股＋熱力圖成分股',universe_count=len(uni),version=VERSION,updated_at=now.isoformat(timespec='minutes'),upcoming=ups,reports=reports,diagnostics={'source_errors':SOURCE_ERRORS,'historical_errors':errors,'coverage':SCAN_STATUS,'calendar_errors':[y for y,v in calendars.items() if v is None],'missing_field_backup':backup_diagnostics},retention_note='依季度保留：1–3月前一年Q4；4–6月Q1；7–9月Q2；10–12月Q3')
    save_json(DATA/'quarterly_earnings_events.json',result)
    save_json(OUT,result)
    # Independent OPM cache includes all saved quarters. EPS/GM and Telegram
    # deduplication retain their existing behavior, even if an OPM source fails.
    try:
        from quarterly_opm import update_opm
        update_opm(history_rows=by, reports=None)
    except Exception as exc:
        print('OPM enrichment pending:', type(exc).__name__, str(exc)[:200], flush=True)
    notify_earnings(ups, reports, now_tpe(), bool(SOURCE_ERRORS), old.get('reports',[]))
    print('quarterly earnings',len(ups),'upcoming',len(reports),'reports','history errors',len(errors))

if __name__=='__main__': main()















