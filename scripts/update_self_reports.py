import attention_eps
from report_digest import send_digest
from sources import *
from eps_news_backup import monthly_fallback

import html
import hashlib
import json
import math
import os
import re
import time
import unicodedata
from html.parser import HTMLParser
from urllib.parse import parse_qs, urlencode, urlparse

VERSION = "2026-12-21-v44-attention-reconciliation"
# Bump only when EPS parsing behavior changes. The first run of this revision
# audits existing official notices once; subsequent runs parse only changed
# source text or notices without a completed check for this revision.
EPS_PARSE_REVISION = "2026-12-25-attention-v6"
EPS_PARSE_REVISION_KEY = "_eps_parse_revision"
EPS_PARSE_FINGERPRINT_KEY = "_eps_parse_fingerprint"

MOPS_BASES = (
    "https://mops.twse.com.tw",
    "https://mopsov.twse.com.tw",
)
MOPS_AJAX_PATH = "/mops/web/ajax_t05st01"

TWSE_NEWS = f"{TWSE}/opendata/t187ap04_L"
TPEX_NEWS = f"{TPEX}/mopsfin_t187ap04_O"

MONITOR_START_DATE = "2026-09-26"
SITE_URL = "https://morris199786.github.io/tw-market-monitor/"

SEARCH_KEYWORDS = (
    "注意交易",
    "公布交易資訊標準",  # MOPS alternate title without 「注意」
    "財務業務",
    "近期財務",
    "自結",
    "自行結算",
    "自行結算損益",
    "近期股價異常",
    "股價異常",
    "投資人區別瞭解",
    "投資人區別了解",
)

SELF_REPORT_KEYWORDS = (
    "自結",
    "自行結算",
    "自行結算損益",
    "自結損益",
    "財務業務資訊",
    "相關財務業務",
    "近期財務資訊",
    "近期財務業務資訊",
    "最近一月",
    "最近一個月",
    "最近一季",
    "最近一個季",
    "單月",
    "單季",
    "近期股價異常",
    "股價異常",
    "投資人區別瞭解",
    "投資人區別了解",
)

ATTENTION_KEYWORDS = (
    "公布注意交易資訊標準",
    "達公布注意交易資訊標準",
    "達注意交易資訊標準",
    "多次達公布注意交易資訊標準",
    "有價證券達公布注意交易資訊標準",
    "注意交易資訊標準",
    "注意交易",
    "公布交易資訊標準",  # e.g. 4741 2026/10/30 notice
    "達公布交易資訊標準",
    "多次達公布交易資訊標準",
)

EXCLUDE_SUBJECT_KEYWORDS = (
    "股票面額", "面額變更", "除權", "除息", "股利", "現金股利",
    "盈餘分配", "董事會", "股東會", "法說會", "法人說明會",
    "增資", "減資", "現金增資", "可轉換公司債", "可轉債",
    "公司債", "私募", "庫藏股", "取得或處分資產", "背書保證",
    "資金貸與", "關係人交易", "更換會計師", "簽證會計師",
    "發言人", "代理發言人", "董事辭任", "獨立董事",
)

MONTH_WORD = r"(?:最近一(?:個)?月|單月|當月|本月)"
QUARTER_WORD = r"(?:最近一(?:個)?季|單季|本季)"
EPS_WORD = r"(?:每股(?:稅後)?(?:盈餘|損益)|每股(?:基本)?盈餘|EPS)(?:\s*[（(]\s*(?:元|新台幣元)\s*[）)])?"

CELL = (
    r"(?:[+-]?(?:\d[\d,]*(?:\.\d+)?|\.\d+)\s*%?"
    r"|\(\s*\d+(?:\.\d+)?\s*\)\s*%?"
    r"|不適用|不適合|無法計算|由虧轉盈|由盈轉虧"
    r"|轉虧為盈|轉盈為虧|虧損減少|虧損增加|N/?A|--+|—|-)"
)


def p(row, names, default=""):
    return pick(row, names, default)


def norm_text(value):
    return re.sub(
        r"\s+",
        " ",
        html.unescape(
            str(value or "")
            .replace("\r", " ")
            .replace("\n", " ")
            .replace("　", " ")
        ),
    ).strip()


def compact_text(value):
    return re.sub(r"\s+", "", norm_text(value))


def normalize_for_parse(value):
    text = unicodedata.normalize("NFKC", html.unescape(str(value or "")))
    text = re.sub(r"<[^>]+>", " ", text)
    return (
        text.replace("−", "-")
        .replace("–", "-")
        .replace("，", ",")
        .replace("％", "%")
        .replace("：", ":")
        .replace("／", "/")
    )


def roc_to_iso(value):
    raw = str(value or "").strip()
    m = re.search(r"(20\d{2})[/-](\d{1,2})[/-](\d{1,2})", raw)
    if m:
        return f"{int(m.group(1)):04d}-{int(m.group(2)):02d}-{int(m.group(3)):02d}"
    m = re.search(r"(\d{2,3})[/-](\d{1,2})[/-](\d{1,2})", raw)
    if m:
        return f"{int(m.group(1)) + 1911:04d}-{int(m.group(2)):02d}-{int(m.group(3)):02d}"
    digits = re.sub(r"\D", "", raw)
    if len(digits) == 8 and digits.startswith("20"):
        return f"{digits[:4]}-{digits[4:6]}-{digits[6:8]}"
    if len(digits) == 7:
        return f"{int(digits[:3]) + 1911:04d}-{digits[3:5]}-{digits[5:7]}"
    return ""


def clean_time(value):
    raw = str(value or "").strip()
    m = re.search(r"(\d{1,2}):(\d{2})(?::(\d{2}))?", raw)
    if m:
        return f"{int(m.group(1)):02d}:{int(m.group(2)):02d}:{int(m.group(3) or 0):02d}"
    digits = re.sub(r"\D", "", raw)
    if not digits:
        return ""
    digits = digits.zfill(6)[-6:]
    return f"{digits[:2]}:{digits[2:4]}:{digits[4:6]}"


def subject_excluded(subject):
    text = compact_text(subject)
    return any(compact_text(k) in text for k in EXCLUDE_SUBJECT_KEYWORDS)


def direct_self_report_subject(subject):
    text = compact_text(subject)

    if not text or subject_excluded(subject):
        return False

    return bool(
        re.search(r"(?:自行結算|自結).{0,16}損益", text)
        or re.search(r"損益.{0,16}(?:自行結算|自結)", text)
    )


def subject_is_candidate(subject):
    text = compact_text(subject)

    if not text or subject_excluded(subject):
        return False

    return (
        direct_self_report_subject(subject)
        or any(compact_text(k) in text for k in ATTENTION_KEYWORDS)
        or any(compact_text(k) in text for k in SELF_REPORT_KEYWORDS)
    )


def pure_revenue_self_report_subject(subject):
    """Conservatively identify titles that are clearly revenue-only disclosures.

    Attention-trading announcements are never filtered.  Any title mentioning
    profit/loss, EPS, net income, or earnings stays on the original detail path.
    """
    text = compact_text(subject)

    if not text:
        return False

    if any(compact_text(k) in text for k in ATTENTION_KEYWORDS):
        return False

    if not re.search(r"(?:自結|自行結算)", text):
        return False

    if not re.search(r"(?:合併)?(?:營業)?(?:收入|營收)", text):
        return False

    if re.search(
        r"損益|盈餘|淨利|淨損|稅後|每股|EPS|財務業務|近期財務",
        text,
        re.I,
    ):
        return False

    return True


def _number(raw, growth=False):
    raw = str(raw or "").strip().replace(",", "").replace(" ", "")
    if not growth and "%" in raw:
        return None
    raw = raw.rstrip("%")
    if re.fullmatch(r"\(\d+(?:\.\d+)?\)", raw):
        raw = "-" + raw[1:-1]
    try:
        value = float(raw)
        return value if math.isfinite(value) else None
    except (TypeError, ValueError):
        return None


def _ad_year(year):
    year = int(year)
    return year + 1911 if year < 1911 else year


def _quarter_num(q):
    return {"一": "1", "二": "2", "三": "3", "四": "4"}.get(str(q), str(q))


def _empty_metrics():
    out = dict.fromkeys((
        "eps", "monthly_eps", "monthly_eps_yoy", "monthly_period",
        "quarter_eps", "quarter_eps_yoy", "quarter_period",
        "monthly_eps_yoy_text", "quarter_eps_yoy_text",
        "monthly_eps_prior", "quarter_eps_prior", "monthly_revenue_yoy",
    ))
    out["eps_parse_status"] = "unrecognized_layout"
    out["eps_parse_reason"] = ""
    return out


def _find_month_period(text):
    patterns = (
        r"(?<!\d)(\d{2,4})\s*年\s*(\d{1,2})\s*月",
        r"(?<!\d)(\d{2,4})\s*[/\.]\s*(\d{1,2})(?!\s*/\s*\d)",
        r"(?<!\d)(20\d{2})[-/](\d{1,2})(?![-/]\d)",
    )
    for pattern in patterns:
        m = re.search(pattern, text)
        if m:
            month = int(m.group(2))
            if 1 <= month <= 12:
                return f"{_ad_year(m.group(1))}-{month:02d}"
    return None


def _find_quarter_period(text):
    text = re.sub(
        r"\d{2,4}\s*年?\s*第?\s*[1-4一二三四]\s*季\s*(?:至|~|～)",
        "",
        text,
    )

    patterns = (
        r"(?<!\d)(\d{2,4})\s*年?\s*第?\s*([1-4一二三四])\s*季",
        r"(?<!\d)(20\d{2})\s*[.]?\s*Q\s*([1-4])",
        r"(?<!\d)(\d{2,3})\s*[.]?\s*Q\s*([1-4])",
    )

    for pattern in patterns:
        m = re.search(pattern, text, re.I)
        if m:
            return f"{_ad_year(m.group(1))}-Q{_quarter_num(m.group(2))}"

    return None


# Additive parser for voluntary YTD self-reports; legacy parsing is unchanged.
def _cumulative_self_report_period(text):
    m = re.search(
        r"(?<!\d)(\d{2,4})\s*年\s*前\s*([1-4一二三四])\s*季\s*(?:累計|自結|合併|損益|財務|資訊|[\s、，])*",
        text,
    )
    if not m or not re.search(r"自結|自行結算", text):
        return None
    return f"{_ad_year(m.group(1))}-Q{_quarter_num(m.group(2))}"


def voluntary_quarter(text):
    """A quarterly title and a YTD paragraph do not make the first EPS a YTD value."""
    title = text.split('\n', 1)[0]
    match = re.search(r'(\d{3,4})年第([一二三四1-4])季(?:合併)?自結(?:合併)?損益', title)
    if not match:
        return {}
    year, q = _ad_year(match[1]), int(_quarter_num(match[2]))
    body = normalize_for_parse(text.split('\n', 1)[-1])
    current = rf'(?:{year}|{year-1911})年第[{q}{"一二三四"[q-1]}]季'
    number = r'([+-]?\d+(?:\.\d+)?)\s*元'
    # A table must put the current, non-cumulative quarter in column one.
    table = re.search(
        rf'(?:會計項目\s*(?:{year}|{year-1911})年0?{q*3-2}~0?{q*3}月|'
        rf'{current}\s*(?:{year}|{year-1911})年前[一二三四1-4]季)'
        r'.{1,550}?(?:基本每股盈餘|稅後EPS)\s*([+-]?\d+(?:\.\d+)?)元?\s+[-\d]', body)
    explicit = re.search(current+r'(?:EPS|[^。；]{0,55}?歸屬母公司[^。；]{0,55}?每股(?:稅後)?盈餘)\s*'+number, body)
    after_profit = re.search(current+r'自結合併稅後利益[^。]{1,100}。?\s*其中歸屬母公司的稅後利益[^。]{1,40}每股稅後盈餘'+number, body)
    values = {_number(m[1]) for m in (explicit, table, after_profit) if m}
    if len(values) != 1 or None in values:
        return {}
    return dict(quarter_period=f'{year}-Q{q}', quarter_eps=values.pop(),
                eps_parse_status='direct_quarter', eps_parse_reason='')


def enrich_cumulative_self_reports(items):
    """Keep explicit YTD figures separate. Never derive single-quarter EPS by subtraction."""
    for item in items:
        if item.get('match_reason') != 'direct_self_report' or item.get('monthly_eps') is not None:
            continue
        text = '\n'.join((item.get('subject') or '', item.get('detail') or ''))
        period = _cumulative_self_report_period(text)
        if not period:
            continue
        if item.pop('cumulative_self_report', False):
            item.update(_empty_metrics())
        single = voluntary_quarter(text)
        if single:
            item.update(single)
        elif '年前' in item.get('subject', ''):
            m = re.search(r'稅後EPS\(多數股權\)\s*([+-]?\d+(?:\.\d+)?)\s*元', normalize_for_parse(text))
            if m:
                item.update(cumulative_eps_pending=_number(m[1]), cumulative_period_pending=period)


def _eps_cells(section):
    """Read only adjacent EPS cells; never scan later notes for numbers."""
    m = re.search(EPS_WORD, section, re.I)

    if not m:
        return []

    tail = section[m.end():]
    tail = re.split(r"\s+[4-9]\s*[.、]\s*[^\d]", tail, maxsplit=1)[0]
    tail = re.sub(
        r"^\s*[（(]?\s*(?:元|新台幣元)\s*[）)]?\s*",
        "",
        tail,
    )
    tail = re.sub(r"^\s*[:：]\s*", "", tail)

    cells = []

    for _ in range(8):
        tail = tail.lstrip(" \t\r\n/|｜")
        token = re.match(CELL, tail, re.I)

        if not token:
            break

        cells.append(token.group(0).strip())
        tail = tail[token.end():]

    return cells


def _growth(raw):
    value = _number(raw, growth=True)
    return value, (
        raw.strip()
        if value is None or "%" in raw
        else f"{value:+.2f}%"
    )


def _extract_eps_triplet(section):
    vals = _eps_cells(section)

    if len(vals) < 3 or "%" in vals[0] or "%" in vals[1]:
        return None

    current = _number(vals[0])

    if current is None:
        return None

    yoy, label = _growth(vals[2])

    return current, _number(vals[1]), yoy, label


def _extract_mops_section_eps(section):
    return _extract_eps_triplet(section)


def _extract_horizontal_eps(text):
    vals = _eps_cells(text)

    if len(vals) in (4, 5):
        mi, my, qi, qy = 0, 1, 2, 3

    elif len(vals) in (6, 7):
        mi, my, qi, qy = 0, 2, 3, 5

    else:
        return None

    if _number(vals[mi]) is None or _number(vals[qi]) is None:
        return None

    month_yoy, month_label = _growth(vals[my])
    quarter_yoy, quarter_label = _growth(vals[qy])

    return {
        "monthly_eps": _number(vals[mi]),
        "monthly_eps_yoy": month_yoy,
        "monthly_eps_yoy_text": month_label,
        "quarter_eps": _number(vals[qi]),
        "quarter_eps_yoy": quarter_yoy,
        "quarter_eps_yoy_text": quarter_label,
    }


def _recover_mops_stacked_eps(text):
    """Read separate recent-month/quarter blocks, never rolling totals."""
    data = normalize_for_parse(text)
    start = re.search(r'財務業務資訊|財務資訊', data)
    if not start:
        return {}
    section = data[start.end():]
    month = re.search(r'最近一月', section)
    quarter = re.search(r'最近一季', section)
    if not month or not quarter or month.start() >= quarter.start():
        return {}
    # A shared horizontal table has both headings before its first EPS row.
    blocks = [('monthly', section[month.end():quarter.start()]),
              ('quarter', re.split(r'最近四季|\s[5-9]\s*[.、]\s*(?:有無|完整財務|其他)',
                                  section[quarter.end():], maxsplit=1)[0])]
    result = {}
    for prefix, block in blocks:
        marker = re.search(r'每股\s*(?:稅後)?\s*(?:基本)?\s*(?:盈餘|損益)\s*(?:[（(]\s*元\s*[）)])?\s*([+-]?\d+(?:\.\d+)?)\s+([+-]?\d+(?:\.\d+)?)\s*%', block)
        period = (_find_month_period(block[:marker.start()]) if prefix == 'monthly'
                  else _find_quarter_period(block[:marker.start()])) if marker else None
        if not marker or not period:
            return {}
        result[prefix + '_eps'] = _number(marker.group(1))
        result[prefix + '_period'] = period
        result[prefix + '_eps_yoy'] = _number(marker.group(2))
    return result


def _recover_mops_financial_eps_row(text):
    """Additive MOPS attention-table recovery; legacy successful results win.

    Locate the actual financial information section even when the heading has
    a parenthetical regulatory explanation. Only accept an adjacent EPS data
    row preceded by separate recent-month and recent-quarter column headings.
    """
    data = normalize_for_parse(text)
    # Some new MOPS notices use 財務業務資訊（...規定...）: instead of 財務業務資訊:
    # Match the heading alone; numeric EPS still requires a verified table row.
    section_start = re.search(r'(?:財務業務資訊|財務資訊)(?![\u4e00-\u9fff])', data)
    if not section_start:
        return {}
    section = data[section_start.end():]
    # Limit accidental matching to the actual disclosure table, not later notes.
    end = re.search(r'(?:\n|\s)(?:4|5|6|7|8|9|10)\s*[.、]\s*(?:有無|其他|完整財務|補充說明)', section)
    if end:
        section = section[:end.start()]
    for marker in reversed(list(re.finditer(EPS_WORD, section, re.I))):
        header = section[:marker.start()]
        if not (re.search(MONTH_WORD, header, re.I) and
                re.search(QUARTER_WORD, header, re.I)):
            continue
        # Restrict each candidate to an EPS line with contiguous numeric cells.
        horizontal = _extract_horizontal_eps(section[marker.start():])
        if not horizontal or horizontal.get('monthly_eps') is None or horizontal.get('quarter_eps') is None:
            continue
        report_month = _find_month_period(header)
        cleaned_header = re.sub(
            r'\d{2,4}\s*年?\s*第?\s*[1-4一二三四]\s*季\s*(?:至|~|～)\s*'
            r'\d{2,4}\s*年?\s*第?\s*[1-4一二三四]\s*季', '', header)
        report_quarter = _find_quarter_period(cleaned_header)
        if not report_quarter:
            # MOPS recent-quarter column sometimes labels Q2 as 上半年.
            # Apply only within a clearly labelled 最近一季 comparison table,
            # never to a stand-alone cumulative half-year EPS statement.
            half = re.search(r'(?<!\d)(\d{2,4})\s*年\s*(上半年|下半年)', cleaned_header)
            if half and re.search(QUARTER_WORD, cleaned_header, re.I):
                report_quarter = f'{_ad_year(half.group(1))}-Q{2 if half.group(2)=="上半年" else 4}'
        if not (report_month and report_quarter):
            continue
        horizontal['monthly_period'] = report_month
        horizontal['quarter_period'] = report_quarter
        return horizontal
    return {}


def _recover_mops_eps_layouts(text):
    """Verified EPS-row fallback for MOPS attention-trading financial tables.

    Handles numeric/parenthesized growth, text growth, and absent growth columns.
    Requires a real EPS row, a preceding 最近一月/最近一季 table header,
    reporting month and quarter; never converts trailing rolling-4Q EPS to Q3.
    No network, hard-coded ticker or stock value, and no change to legacy parsers.
    """
    data = normalize_for_parse(text)
    heading = re.search(r'財務業務資訊|財務資訊', data)
    if not heading:
        return {}
    section = data[heading.end():]
    # Stop before the numbered legal-disclosure notes, which often contain EPS.
    stop = re.search(r'\s[5-9]\s*[.、]\s*(?:有無|完整財務|其他)', section)
    if stop:
        section = section[:stop.start()]
    # The last EPS data row belongs to the financial-information table.
    # Ignore the earlier regulatory notice about par-value comparability.
    markers = list(re.finditer(r'每股\s*(?:稅後)?\s*(?:基本)?\s*(?:盈餘|損益)(?:\s*[（(]\s*(?:虧損|元|新台幣元)\s*[）)])?|EPS', section, re.I))
    for marker in reversed(markers):
        header = section[:marker.start()]
        if not (re.search(MONTH_WORD, header, re.I) and
                re.search(QUARTER_WORD, header, re.I)):
            continue
        month = _find_month_period(header)
        # Prefer current-year quarter explicitly in the recent-quarter table.
        current_year = int(month[:4]) if month else None
        quarters = [(int(y), str(q)) for y, q in re.findall(
            r'(?<!\d)(\d{2,4})\s*年?\s*第?\s*([1-4一二三四])\s*季', header)]
        quarter = next((f'{_ad_year(y)}-Q{_quarter_num(q)}'
                        for y, q in reversed(quarters)
                        if _ad_year(y) == current_year), None)
        if quarter is None:
            half = re.search(r'(?<!\d)(\d{2,4})\s*年\s*(上半年|下半年)', header)
            if half and _ad_year(half.group(1)) == current_year:
                quarter = f'{current_year}-Q{2 if half.group(2)=="上半年" else 4}'
        if not month or not quarter:
            continue
        # Extract precisely the EPS row; do not consume subsequent legal notes.
        tail = section[marker.end():]
        tail = re.sub(r'^\s*(?:[（(]\s*元\s*[）)]|元)\s*', '', tail)
        # An EPS row may label its values 追溯調整 (also filed as 追朔調整).
        # Skip only this exact annotation immediately before a numeric cell.
        # Keep unknown prose rejected; never search ahead for arbitrary numbers.
        tail = re.sub(
            r'^\s*(?:[（(]\s*追[溯朔]\s*調整\s*[）)]|追[溯朔]\s*調整)'
            r'\s*[:：]?\s*(?=[+\-\d(])', '', tail)
        row = re.split(r'\s[5-9]\s*[.、]\s*(?:有無|完整財務|其他)', tail, maxsplit=1)[0]
        row = row[:160]
        # Matches parentheses negative EPS and negative percentages, plus text YoY.
        token_rx = (r'\(\s*[+-]?\d+(?:\.\d+)?\s*%?\s*\)\s*%?'
                    r'|[+-]?\d[\d,]*(?:\.\d+)?\s*%?'
                    r'|虧轉盈|盈轉虧|由虧轉盈|由盈轉虧|轉虧為盈|轉盈為虧'
                    r'|不適用|無法計算|N/?A')
        tokens = []
        for m in re.finditer(token_rx, row, re.I):
            # Only a contiguous numeric row; a stray (元) is permitted afterward.
            if row[:m.start()].strip(' \t\n|/｜') and not tokens:
                break
            if tokens and row[prior_end:m.start()].strip(' \t\n|/｜'):
                break
            tokens.append(m.group().strip())
            prior_end = m.end()
            if len(tokens) >= 5:
                break
        def value(token):
            return _number(token)
        def yoy(token):
            token = token.replace(' ', '')
            if token.startswith('(') and token.endswith(')'):
                token = '-' + token[1:-1]
            if token.endswith('%'):
                token = token[:-1]
            number = _number(token, growth=True)
            if number is not None:
                return number, f'{number:+.2f}%'
            return None, token
        if len(tokens) == 5:
            monthly, quarter_eps = value(tokens[0]), value(tokens[2])
            my, mytext = yoy(tokens[1]); qy, qytext = yoy(tokens[3])
        elif len(tokens) == 3:
            # No year-over-year growth columns in EPS row; month/Q/rolling-4Q.
            monthly, quarter_eps = value(tokens[0]), value(tokens[1])
            my = qy = None
            mytext = qytext = None
        else:
            continue
        if monthly is None or quarter_eps is None:
            continue
        return dict(monthly_eps=monthly, quarter_eps=quarter_eps,
                    monthly_eps_yoy=my, monthly_eps_yoy_text=mytext,
                    quarter_eps_yoy=qy, quarter_eps_yoy_text=qytext,
                    monthly_period=month, quarter_period=quarter)
    return {}


def _slice_semantic_sections(text):
    markers = []

    for kind, pattern in (
        ("monthly", MONTH_WORD),
        ("quarter", QUARTER_WORD),
    ):
        for m in re.finditer(pattern, text, re.I):
            markers.append((m.start(), kind))

    markers.sort()
    sections = {}

    for start, kind in markers:
        if kind in sections:
            continue

        end = len(text)

        for next_start, next_kind in markers:
            if next_start > start and next_kind != kind:
                end = next_start
                break

        section = text[start:end]

        cumulative = re.search(r"最近四季累計", section)

        if cumulative:
            section = section[:cumulative.start()]

        sections[kind] = section

    return sections


def _fallback_period_sections(text):
    month = re.search(
        r"(?<!\d)(?:\d{2,4}\s*年\s*\d{1,2}\s*月|20\d{2}[-/]\d{1,2})",
        text,
    )

    quarter = re.search(
        r"(?<!\d)(?:\d{2,4}\s*年\s*第?\s*[1-4一二三四]\s*季|20\d{2}\s*[.]?\s*Q\s*[1-4])",
        text,
        re.I,
    )

    sections = {}

    if month and quarter:
        if month.start() < quarter.start():
            sections["monthly"] = text[month.start():quarter.start()]
            sections["quarter"] = text[quarter.start():]

        else:
            sections["quarter"] = text[quarter.start():month.start()]
            sections["monthly"] = text[month.start():]

    return sections


def _extract_direct_self_report_metrics(text):
    """Only explicitly labelled single-month EPS; never use cumulative EPS.

    Voluntary disclosures need not include a previous quarter or YoY value.
    Missing values remain None and use the existing presentation rules.
    """
    normalized = normalize_for_parse(text)
    if not re.search(r"(?:自行結算|自結).{0,16}損益|損益.{0,16}(?:自行結算|自結)",
                     compact_text(normalized)):
        return None

    label = r"(?:每股(?:稅後)?(?:盈餘|損益)|每股(?:基本)?盈餘|EPS)"
    number = r"(\(?[+-]?(?:\d[\d,]*(?:\.\d+)?|\.\d+)\)?)"
    # Keep the month label adjacent to EPS: don't cross a net-income field,
    # a cumulative-period label, or another numeric item to find a value.
    patterns = (
        rf"(?:當月|本月|單月)\s*{label}\s*(?:\(元\)|元)?\s*(?:[:：]|為)?\s*{number}",
        rf"{label}\s*(?:\(元\)|元)?\s*(?:[:：])?\s*(?:當月|本月|單月)\s*(?:[:：]|為)?\s*{number}",
    )
    match = next((m for pattern in patterns
                  if (m := re.search(pattern, normalized, re.I))), None)
    if match is None:
        return None
    value = _number(match.group(1))
    if value is None:
        return None

    # Prefer the reporting month in the subject over the announcement date.
    period_match = re.search(
        r"(?:截至|本公司|公告)[^\n]{0,30}?((?:20\d{2}|\d{2,3})\s*年\s*\d{1,2}\s*月)",
        normalized,
    )
    period = _find_month_period(period_match.group(1)) if period_match else None
    if not period:
        period_match = re.search(r"(?:20\d{2}|\d{2,3})\s*年\s*\d{1,2}\s*月", normalized)
        period = _find_month_period(period_match.group()) if period_match else None

    return {"eps": value, "monthly_eps": value, "monthly_period": period}


def explicit_table_metrics(text):
    """Parse explicit monthly/quarter table headers, not introductory prose."""
    result = {}
    markers = list(re.finditer(
        r"(?:科目\s*/\s*|\([12]\)\s*)(單月|單季)", text))
    for i, marker in enumerate(markers):
        end = markers[i+1].start() if i+1 < len(markers) else len(text)
        section = text[marker.end():end]
        section = re.split(r"(?:科目\s*/\s*|\(3\)\s*)最近", section)[0]
        # Parenthesized percentages occur in MOPS negative growth cells.
        section = re.sub(r"\(\s*(\d+(?:\.\d+)?)\s*%\s*\)", r"-\1%", section)
        values = _extract_eps_triplet(section)
        if not values:
            continue
        prefix = "monthly" if marker.group(1) == "單月" else "quarter"
        period = _find_month_period(section) if prefix == "monthly" else _find_quarter_period(section)
        if not period:
            continue
        result.update({prefix+"_eps": values[0], prefix+"_period": period,
                       prefix+"_eps_yoy": values[2], prefix+"_eps_yoy_text": values[3]})
    return result



def _recover_mops_annotated_block_eps(text):
    """Strict fallback for MOPS (1)單月 / (2)單季 / (3)四季 disclosures.

    Read the first numeric EPS row *inside each labelled block* only.  A
    parenthesized unit and a following restatement annotation are allowed;
    never scan across another metric or use the rolling-four-quarter block.
    """
    source = normalize_for_parse(text)
    heading = re.search(r"財務業務資訊|財務資訊", source)
    if not heading:
        return {}
    source = source[heading.end():]
    block_markers = list(re.finditer(
        r"\(\s*([123])\s*\)\s*(單月|單季|最近四季累計)", source))
    blocks = {}
    for index, marker in enumerate(block_markers):
        number, label = marker.groups()
        if (number, label) not in (("1", "單月"), ("2", "單季")):
            continue
        end = (block_markers[index+1].start()
               if index+1 < len(block_markers) else len(source))
        blocks[label] = source[marker.end():end]
    if not all(label in blocks for label in ("單月", "單季")):
        return {}

    result = {}
    for label, prefix in (("單月", "monthly"), ("單季", "quarter")):
        block = blocks[label]
        period = (_find_month_period(block) if label == "單月"
                  else _find_quarter_period(block))
        if not period:
            return {}
        # The line is always read after an explicit EPS label, never after an
        # arbitrary amount, revenue figure, or rolling four-quarter heading.
        eps_label = re.search(
            r"(?:每股\s*(?:稅後)?\s*(?:基本)?\s*(?:盈餘|損益)|\bEPS\b)",
            block, re.I)
        if not eps_label:
            return {}
        tail = block[eps_label.end():]
        # Accept one unit and up to two short parenthetical annotations.
        # Reject any unrecognised text or later-line search before EPS.
        tail = re.sub(r"^\s*(?:[（(]\s*(?:元|新台幣元)\s*[）)])?", "", tail)
        for _ in range(2):
            note = re.match(r"^\s*[（(]\s*([^（）()\n]{1,32})\s*[）)]", tail)
            if not note:
                break
            note_text = re.sub(r"\s+", "", note.group(1))
            if not re.fullmatch(r"(?:除權後)?追[溯朔]調整|除權後(?:追[溯朔]調整)?|重編後|調整後", note_text):
                return {}
            tail = tail[note.end():]
        numeric = r"([+-]?(?:\d[\d,]*(?:\.\d+)?|\.\d+))"
        row = re.match(
            r"^\s*" + numeric + r"\s+" + numeric +
            r"\s+" + numeric + r"\s*%", tail)
        if not row:
            return {}
        current, previous, growth = map(lambda x: _number(x), row.groups())
        if current is None or previous is None or growth is None:
            return {}
        result[prefix+"_eps"] = current
        result[prefix+"_period"] = period
        result[prefix+"_eps_yoy"] = growth
        result[prefix+"_eps_yoy_text"] = f"{growth:+.2f}%"
    return result

def _verified_separate_mops_quarter(text):
    """Read an explicitly labelled (2)單季 comparison row, never an adjacent
    去年同期 cell. This deliberately does NOT handle arbitrary/new layouts.

    The EPS row must have current/last-year/YoY fields, a dated quarter label,
    and an internally consistent YoY. Unknown layouts keep the legacy result.
    """
    source = normalize_for_parse(text)
    # Require (1)單月, (2)單季, and (3)最近四季累計 in order.  This is the
    # structure seen in the affected MOPS attention-trading disclosures.
    month = re.search(r"\(\s*1\s*\)\s*單月", source)
    quarter = re.search(r"\(\s*2\s*\)\s*單季", source)
    rolling = re.search(r"\(\s*3\s*\)\s*最近四季累計", source)
    if not (month and quarter and rolling and month.start() < quarter.start() < rolling.start()):
        return None
    block = source[quarter.end():rolling.start()]
    period = _find_quarter_period(block)
    if not period:
        return None
    # A single labelled EPS row.  Numeric token positions must be adjacent:
    # current EPS, last-year same-quarter EPS, year-on-year growth percentage.
    matches = list(re.finditer(EPS_WORD, block, re.I))
    if len(matches) != 1:
        return None
    cells = _eps_cells(block[matches[0].start():])
    if len(cells) < 3:
        return None
    current, prior = _number(cells[0]), _number(cells[1])
    yoy = _number(cells[2], growth=True)
    if current is None or prior in (None, 0) or yoy is None:
        return None
    # For loss-to-profit and negative bases, MOPS reports the change with
    # the absolute value of prior-year EPS in the denominator.
    implied = 100.0 * (current - prior) / abs(prior)
    # Published EPS is rounded to cents; the ratio may use unrounded EPS.
    # Allow at most one cent of numerator and denominator rounding plus 1pp.
    rounding_tolerance = 1.0 + 100.0 * (0.005 + abs(current / prior) * 0.005) / abs(prior)
    if abs(implied - yoy) > rounding_tolerance:
        return None
    return {'quarter_eps': current, 'quarter_period': period,
            'quarter_eps_yoy': yoy, 'quarter_eps_yoy_text': f'{yoy:+g}%',
            'quarter_prior_year_eps': prior}


def _verified_mops_attention_eps_blocks(text):
    """Conservative MOPS attention table reader for two explicit layouts.

    Handles separately headed (1)單月/(2)單季 tables and the TWSE
    '科目 最近一個月/最近一季' format. Never reads rolling-four-quarter EPS.
    It will not infer values from narratives, an unlabeled row or an
    incomplete/ambiguous table. The matched EPS row itself is authoritative.
    """
    source = normalize_for_parse(text)
    head = re.search(r'財務業務資訊|財務資訊', source)
    if not head:
        return {}
    body = source[head.end():]
    end = re.search(r'\s5\s*[.、]\s*有無|\s7\s*[.、]\s*完整財務', body)
    if end:
        body = body[:end.start()]

    # Two alternative heading formats; don't combine them across a notice.
    blocks = []
    sep_month = re.search(r'\(\s*1\s*\)\s*單月\s*[:：]?', body)
    sep_quarter = re.search(r'\(\s*2\s*\)\s*單季\s*[:：]?', body)
    sep_rolling = re.search(r'\(\s*3\s*\)\s*最近四季累計', body)
    if (sep_month and sep_quarter and sep_rolling and
            sep_month.start() < sep_quarter.start() < sep_rolling.start()):
        blocks = [
            ('monthly', body[sep_month.end():sep_quarter.start()], 'triplet'),
            ('quarter', body[sep_quarter.end():sep_rolling.start()], 'triplet'),
        ]
    else:
        m = re.search(r'科目\s*最近一個?月', body)
        q = re.search(r'科目\s*最近一季', body)
        if m and q and m.start() < q.start():
            blocks = [
                ('monthly', body[m.end():q.start()], 'paired'),
                ('quarter', body[q.end():], 'paired'),
            ]
    if len(blocks) != 2:
        return {}

    output = {}
    for kind, block, style in blocks:
        # Period must be in this block, not inferred from the announcement day.
        period = (_find_month_period(block) if kind == 'monthly'
                  else _find_quarter_period(block))
        if not period:
            return {}
        # Exactly one EPS row per section, with unit and optional short
        # adjustment annotation; reject ambiguous multiple EPS labels.
        markers = list(re.finditer(
            r'每股\s*(?:稅後)?\s*(?:基本)?\s*(?:盈餘|損益)', block, re.I))
        if len(markers) != 1:
            return {}
        tail = block[markers[0].end():]
        # Optional (元) and (除權後追溯調整), at most two annotations.
        for _ in range(3):
            note = re.match(r'^\s*[（(]\s*([^（）()]{1,28})\s*[）)]', tail)
            if not note:
                break
            value = re.sub(r'\s+', '', note.group(1))
            if value not in ('元', '新台幣元', '追溯調整', '追朔調整',
                             '除權後追溯調整', '除權後追朔調整', '重編後', '調整後'):
                # Parenthesized negative EPS is the value, not an annotation.
                if re.fullmatch(r'[+-]?\d[\d,]*(?:\.\d+)?', value):
                    break
                return {}
            tail = tail[note.end():]
        # No jumping ahead to other lines, and do not consume an extra column.
        number = r'(\([+-]?\d[\d,]*(?:\.\d+)?\)|[+-]?\d[\d,]*(?:\.\d+)?)'
        percentage = r'(\([+-]?\d[\d,]*(?:\.\d+)?\s*%\)|[+-]?\d[\d,]*(?:\.\d+)?\s*%)'
        if style == 'triplet':
            pattern = r'^\s*'+number+r'\s+'+number+r'\s+'+percentage+r'(?!\S)'
        else:
            pattern = r'^\s*'+number+r'\s+'+percentage+r'(?!\S)'
        m = re.match(pattern, tail)
        if not m:
            return {}
        current = _number(m.group(1))
        yoy_raw = m.group(3 if style == 'triplet' else 2).replace(' ', '')
        if yoy_raw.startswith('(') and yoy_raw.endswith(')'):
            yoy_raw = '-' + yoy_raw[1:-1]
        yoy = _number(yoy_raw, growth=True)
        if current is None or yoy is None:
            return {}
        if style == 'triplet':
            previous = _number(m.group(2))
            if previous in (None, 0):
                # Still allow a well-formed EPS row with zero prior comparison
                # but do not claim to have verified its percentage.
                if previous is None:
                    return {}
            else:
                implied = 100.0 * (current - previous) / abs(previous)
                tolerance = 1.0 + 100.0 * (0.005 + abs(current/previous)*0.005) / abs(previous)
                if abs(implied-yoy) > tolerance:
                    return {}
        output[kind+'_eps'] = current
        output[kind+'_period'] = period
        output[kind+'_eps_yoy'] = yoy
        output[kind+'_eps_yoy_text'] = f'{yoy:+g}%'
        if style == 'triplet':
            output[kind+'_prior_year_eps'] = previous
    return output


def attention_metrics(text, published=None):
    from calendar import monthrange
    out = _empty_metrics()
    out.update(attention_eps.read_table(normalize_for_parse(text)))
    for kind in ('monthly', 'quarter'):
        period = out[kind+'_period']
        if not period or not published:
            continue
        y, n = period.split('-')
        month = int(n[1:])*3 if kind == 'quarter' else int(n)
        end = f'{y}-{month:02d}-{monthrange(int(y),month)[1]:02d}'
        if end > published:
            for suffix in ('eps','period','eps_yoy','eps_yoy_text','eps_prior'):
                out[kind+'_'+suffix] = None
            if kind == 'monthly':
                out['monthly_revenue_yoy'] = None
    out['eps'] = out['monthly_eps']
    if out['monthly_eps'] is None:
        out.update(eps_parse_status='failed', eps_parse_reason='monthly_table_unverified')
    elif out['quarter_eps'] is None:
        out.update(eps_parse_status='partial', eps_parse_reason='quarter_table_unverified')
    else:
        out.update(eps_parse_status='parsed', eps_parse_reason='')
    return out


def extract_metrics(text):
    text = normalize_for_parse(text)
    out = _empty_metrics()

    # Never let the legacy voluntary-report fallbacks reinterpret a dated
    # vertical comparison as a horizontal EPS row, even on a partial parse.
    if (attention_disclosure(text) or
            (re.search(attention_eps.MONTH, text) and re.search(attention_eps.QUARTER, text))):
        return attention_metrics(text)
    if not re.search(EPS_WORD, text, re.I):
        out["eps_parse_reason"] = "eps_label_not_found"
        return out

    sections = _slice_semantic_sections(text)

    if not sections.get("monthly") or not sections.get("quarter"):
        fallback = _fallback_period_sections(text)
        sections.setdefault("monthly", fallback.get("monthly"))
        sections.setdefault("quarter", fallback.get("quarter"))

    month_section = sections.get("monthly") or ""
    quarter_section = sections.get("quarter") or ""

    out["monthly_period"] = _find_month_period(month_section or text)
    out["quarter_period"] = _find_quarter_period(quarter_section or text)

    month_values = (
        _extract_eps_triplet(month_section)
        if month_section
        else None
    )

    quarter_values = (
        _extract_eps_triplet(quarter_section)
        if quarter_section
        else None
    )

    if month_values is None and month_section:
        month_values = _extract_mops_section_eps(month_section)

    if quarter_values is None and quarter_section:
        quarter_values = _extract_mops_section_eps(quarter_section)

    if month_values:
        out["monthly_eps"] = month_values[0]
        out["monthly_eps_yoy"] = month_values[2]
        out["monthly_eps_yoy_text"] = month_values[3]

    if quarter_values:
        out["quarter_eps"] = quarter_values[0]
        out["quarter_eps_yoy"] = quarter_values[2]
        out["quarter_eps_yoy_text"] = quarter_values[3]

    eps_marker = re.search(EPS_WORD, text, re.I)
    month_marker = re.search(MONTH_WORD, text, re.I)
    quarter_marker = re.search(QUARTER_WORD, text, re.I)

    shared_horizontal_eps_row = bool(
        eps_marker
        and month_marker
        and quarter_marker
        and month_marker.start() < eps_marker.start()
        and quarter_marker.start() < eps_marker.start()
    )

    if shared_horizontal_eps_row:
        for key in (
            "monthly_eps",
            "monthly_eps_yoy",
            "monthly_eps_yoy_text",
            "quarter_eps",
            "quarter_eps_yoy",
            "quarter_eps_yoy_text",
        ):
            out[key] = None

        header = text[month_marker.start():eps_marker.start()]

        header = re.sub(
            r"\d{2,4}\s*年?\s*第?\s*[1-4一二三四]\s*季\s*"
            r"(?:至|~|～)\s*"
            r"\d{2,4}\s*年?\s*第?\s*[1-4一二三四]\s*季",
            "",
            header,
        )

        out["monthly_period"] = _find_month_period(header)

        header = re.split(
            r"營業收入|營收",
            header,
            maxsplit=1,
        )[0]

        quarters = re.findall(
            r"(?<!\d)(\d{2,4})\s*年?\s*第?\s*([1-4一二三四])\s*季",
            header,
        )

        out["quarter_period"] = (
            max(
                f"{_ad_year(y)}-Q{_quarter_num(q)}"
                for y, q in quarters
            )
            if quarters
            else _find_quarter_period(header)
        )

    if shared_horizontal_eps_row:
        horizontal = _extract_horizontal_eps(text)

        if horizontal:
            for key, value in horizontal.items():
                if (
                    shared_horizontal_eps_row
                    or out.get(key) is None
                ):
                    out[key] = value

    if not out.get("monthly_period"):
        out["monthly_period"] = _find_month_period(text)

    if not out.get("quarter_period"):
        out["quarter_period"] = _find_quarter_period(text)

    # Add voluntary disclosures after the existing attention-report parser.
    # Do not discard a parsed quarter or YoY comparison.
    direct = _extract_direct_self_report_metrics(text)
    if direct and out["monthly_eps"] is None:
        out.update(direct)

    # Only fill missing metrics; preserve already successful legacy layouts.
    explicit = explicit_table_metrics(text)
    for prefix in ("monthly", "quarter"):
        if out.get(prefix+"_eps") is None and explicit.get(prefix+"_eps") is not None:
            for suffix in ("eps", "period", "eps_yoy", "eps_yoy_text"):
                out[prefix+"_"+suffix] = explicit.get(prefix+"_"+suffix)

    # Rescue only missing values. Existing successful layouts remain authoritative.
    if out.get('monthly_eps') is None or out.get('quarter_eps') is None:
        repaired = _recover_mops_financial_eps_row(text)
        for key, value in repaired.items():
            if out.get(key) is None and value is not None:
                out[key] = value

    # Strict verified official-table rescue. This supplements missing values;
    # if a legacy parser assigned the *monthly* EPS to the quarter column,
    # correct that misalignment only when the complete table independently
    # confirms both numbers and reporting periods.
    verified_table = _recover_mops_eps_layouts(text)
    if verified_table:
        for prefix in ('monthly', 'quarter'):
            old_eps = out.get(prefix + '_eps')
            confirmed = verified_table[prefix + '_eps']
            if old_eps is None:
                for suffix in ('eps', 'period', 'eps_yoy', 'eps_yoy_text'):
                    out[prefix + '_' + suffix] = verified_table.get(prefix + '_' + suffix)
            elif (prefix == 'quarter' and
                  old_eps == verified_table['monthly_eps'] and
                  old_eps != confirmed):
                for suffix in ('eps', 'period', 'eps_yoy', 'eps_yoy_text'):
                    out[prefix + '_' + suffix] = verified_table.get(prefix + '_' + suffix)
        # Correct mislabelled periods only if independently confirmed row EPS
        # matches; don't rewrite any different valid EPS number.
        for prefix in ('monthly', 'quarter'):
            if out.get(prefix + '_eps') == verified_table[prefix + '_eps']:
                out[prefix + '_period'] = verified_table[prefix + '_period']

    # MOPS annual/quarter EPS row can include `(除權後追溯調整)` after `(元)`.
    # Parse the labelled monthly and quarterly blocks only; ignore rolling 4Q.
    annotated = _recover_mops_annotated_block_eps(text)
    for prefix in ('monthly', 'quarter'):
        if out.get(prefix + '_eps') is None and annotated.get(prefix + '_eps') is not None:
            for suffix in ('eps', 'period', 'eps_yoy', 'eps_yoy_text'):
                out[prefix + '_' + suffix] = annotated.get(prefix + '_' + suffix)

    stacked = _recover_mops_stacked_eps(text)
    for prefix in ('monthly', 'quarter'):
        if out.get(prefix + '_eps') is None and stacked.get(prefix + '_eps') is not None:
            for suffix in ('eps', 'period', 'eps_yoy'):
                out[prefix + '_' + suffix] = stacked.get(prefix + '_' + suffix)

    # Narrow verified correction: several MOPS notices with parenthesized
    # (115第3季)/(114第3季) headers made a legacy fallback select the
    # *last-year* column as this quarter's EPS.  Do not re-parse any
    # correctly handled case, and do not guess when the original table cannot
    # be independently verified.
    verified_quarter = _verified_separate_mops_quarter(text)
    if verified_quarter and out.get('quarter_period') == verified_quarter['quarter_period']:
        observed = out.get('quarter_eps')
        if (observed is not None
                and abs(observed - verified_quarter['quarter_prior_year_eps']) < 1e-7
                and abs(observed - verified_quarter['quarter_eps']) > 1e-7):
            out['quarter_eps'] = verified_quarter['quarter_eps']
            out['quarter_eps_yoy'] = verified_quarter['quarter_eps_yoy']
            out['quarter_eps_yoy_text'] = verified_quarter['quarter_eps_yoy_text']
            out['eps_parse_reason'] = 'verified_mops_prior_year_column_corrected'

    # Separate verified MOPS attention blocks; preserve legacy successes.
    # Fill genuinely absent values, or correct only a proven last-year-column
    # mistake. Unrelated/ambiguous values are never overwritten.
    official_blocks = _verified_mops_attention_eps_blocks(text)
    if official_blocks:
        for kind in ('monthly', 'quarter'):
            actual = official_blocks[kind+'_eps']
            old = out.get(kind+'_eps')
            prior = official_blocks.get(kind+'_prior_year_eps')
            same_period = out.get(kind+'_period') in (None, official_blocks[kind+'_period'])
            if same_period and (old is None or
                    (prior is not None and abs(old-prior) < 1e-7 and abs(old-actual) > 1e-7)):
                for suffix in ('eps','period','eps_yoy','eps_yoy_text'):
                    out[kind+'_'+suffix] = official_blocks[kind+'_'+suffix]

    out["eps"] = out["monthly_eps"]

    if (
        out["monthly_eps"] is not None
        and out["quarter_eps"] is not None
    ):
        out["eps_parse_status"] = "parsed"
        out["eps_parse_reason"] = ""

    elif direct and out["monthly_eps"] is not None:
        out["eps_parse_status"] = "direct_self_report"
        out["eps_parse_reason"] = ""

    elif (
        out["monthly_eps"] is not None
        or out["quarter_eps"] is not None
    ):
        out["eps_parse_status"] = "partial"
        out["eps_parse_reason"] = "only_one_eps_section_parsed"

    else:
        out["eps_parse_status"] = "failed"
        out["eps_parse_reason"] = "eps_values_not_parsed"

    return out


class RowParser(HTMLParser):
    def __init__(self):
        super().__init__()
        self.rows = []
        self.in_tr = False
        self.current_text = []
        self.current_attrs = []

    def handle_starttag(self, tag, attrs):
        if tag == "tr":
            self.in_tr = True
            self.current_text = []
            self.current_attrs = []

        if not self.in_tr:
            return

        attrs = dict(attrs)

        for key in ("href", "onclick", "action", "value"):
            if attrs.get(key):
                self.current_attrs.append(str(attrs[key]))

    def handle_data(self, data):
        if self.in_tr:
            self.current_text.append(data)

    def handle_endtag(self, tag):
        if tag != "tr" or not self.in_tr:
            return

        text = norm_text(" ".join(self.current_text))

        if text:
            self.rows.append({
                "text": text,
                "attrs": list(self.current_attrs),
            })

        self.in_tr = False
        self.current_text = []
        self.current_attrs = []


def mops_headers():
    return {
        "User-Agent": (
            "Mozilla/5.0 (Windows NT 10.0; Win64; x64) "
            "AppleWebKit/537.36 (KHTML, like Gecko) "
            "Chrome/129.0 Safari/537.36"
        ),
        "Accept": (
            "text/html,application/xhtml+xml,"
            "application/xml;q=0.9,*/*;q=0.8"
        ),
        "Accept-Language": "zh-TW,zh;q=0.9,en;q=0.6",
        "Referer": "https://mops.twse.com.tw/mops/web/t05st01",
    }


def fetch_mops(base, payload, timeout=45):
    response = S.post(
        base + MOPS_AJAX_PATH,
        data=payload,
        headers=mops_headers(),
        timeout=timeout,
    )

    response.raise_for_status()

    if (
        not response.encoding
        or response.encoding.lower() == "iso-8859-1"
    ):
        response.encoding = (
            response.apparent_encoding
            or "utf-8"
        )

    return response.text


def parse_rows(html_text):
    parser = RowParser()
    parser.feed(html_text)
    return parser.rows


def query_payloads(iso_date, keyword):
    dt = datetime.strptime(iso_date, "%Y-%m-%d")
    roc_year = dt.year - 1911
    month = str(dt.month)
    day = str(dt.day)

    return [
        {
            "firstin": "1",
            "step": "1",
            "off": "1",
            "TYPEK": "all",
            "year": str(roc_year),
            "month": month,
            "b_date": day,
            "e_date": day,
            "keyword4": keyword,
            "queryName": "co_id",
            "co_id": "",
        },
        {
            "firstin": "1",
            "step": "1",
            "TYPEK": "all",
            "year": str(roc_year),
            "month": month,
            "b_date": day,
            "e_date": day,
            "keyWord": keyword,
            "Condition2": "",
            "keyWord2": "",
        },
        {
            "firstin": "1",
            "step": "1",
            "TYPEK": "all",
            "year": str(roc_year),
            "month1": month,
            "b_date": day,
            "e_date": day,
            "keyWord": keyword,
            "KIND": "all",
        },
    ]


def extract_detail_params(
    attrs,
    ticker,
    publish_date,
    publish_time,
):
    blob = " ".join(attrs or [])

    params = {
        "firstin": "1",
        "step": "2",
        "co_id": ticker,
    }

    for match in re.finditer(
        r"https?://[^'\"\s]+",
        blob,
    ):
        try:
            qs = parse_qs(
                urlparse(
                    html.unescape(match.group(0))
                ).query
            )

            for key in (
                "seq_no",
                "spoke_time",
                "spoke_date",
                "skey",
                "TYPEK",
                "off",
            ):
                if qs.get(key):
                    params[key] = qs[key][0]

        except Exception:
            pass

    for key in (
        "seq_no",
        "spoke_time",
        "spoke_date",
        "skey",
        "TYPEK",
        "off",
    ):
        if key in params:
            continue

        match = re.search(
            rf"{key}(?:\.value)?\s*=\s*"
            rf"['\"]?([^&'\"\s,)]+)",
            blob,
            re.I,
        )

        if match:
            params[key] = match.group(1)

    params.setdefault("TYPEK", "all")
    if "spoke_date" not in params:
        params["spoke_date"] = (
            f"{int(publish_date[:4]) - 1911}"
            f"{publish_date[5:7]}"
            f"{publish_date[8:10]}"
        )

    if (
        "spoke_time" not in params
        and publish_time
    ):
        params["spoke_time"] = publish_time.replace(":", "")

    return params


def _matches_notice(text, payload):
    """A successful HTTP response can be a different filing for this company."""
    if not re.search(r'(?<!\d)' + re.escape(payload['COMPANY_ID']) + r'(?!\d)', text[:160]):
        return False
    for pattern, expected, convert in (
        (r'發言日期\s*[:：]?\s*([\d/-]+)', payload['SPOKE_DATE'], roc_to_iso),
        (r'發言時間\s*[:：]?\s*([\d:]+)', payload['SPOKE_TIME'], clean_time),
        (r'序號\s*[:：]?\s*(\d+)', payload['SEQ_NO'], lambda x: str(int(x))),
    ):
        match = re.search(pattern, text)
        if expected and (not match or convert(match[1]) != convert(expected)):
            return False
    return True


def fetch_detail(params, timeout=(15, 45)):
    errors = []

    if not params.get("seq_no"):
        return "", "", "missing_seq_no"

    date = str(params.get("spoke_date", ""))

    if len(date) == 7:
        date = (
            str(int(date[:3]) + 1911)
            + date[3:]
        )

    payload = {
        "firstin": "true",
        "TYPEK": params.get("TYPEK", "all"),
        "step": "1",
        "COMPANY_ID": params["co_id"],
        "SPOKE_DATE": date,
        "SPOKE_TIME": params.get("spoke_time", ""),
        "SEQ_NO": params["seq_no"],
        "skey": (
            params.get("skey")
            or params["co_id"]
            + date
            + params["seq_no"]
        ),
    }

    for base in reversed(MOPS_BASES):
        url = base + "/mops/web/ajax_t05sr01_1"

        try:
            response = S.post(
                url,
                data=payload,
                headers=mops_headers(),
                timeout=timeout,
            )

            response.raise_for_status()

            if (
                not response.encoding
                or response.encoding.lower()
                == "iso-8859-1"
            ):
                response.encoding = (
                    response.apparent_encoding
                    or "utf-8"
                )

            clean = norm_text(
                re.sub(
                    r"<[^>]+>",
                    " ",
                    re.sub(r"<script\b[^>]*>.*?</script>", " ", response.text, flags=re.I | re.S),
                )
            )

            if (
                _matches_notice(clean, payload)
                and (attention_eps.LABEL.search(normalize_for_parse(clean))
                     or re.search(r'財務(?:業務)?資訊.{0,450}(?:最近一個?月|單月)', clean))
            ):
                return (
                    clean,
                    url + "?" + urlencode(payload),
                    "",
                )

            errors.append(
                base + ":detail_validation_failed"
            )

        except Exception as exc:
            errors.append(
                base + ":" + type(exc).__name__
            )

    return "", "", ";".join(errors)


def attention_disclosure(subject, detail=""):
    """Recognize exchange-triggered equity filings without requiring 注意交易."""
    title = compact_text(normalize_for_parse(subject))
    body = compact_text(normalize_for_parse(detail))
    trigger = (
        r"注意交易|注意股|公[布佈](?:注意)?交易資訊標準|交易異常|異常交易"
        r"|(?:股(?:\(債\))?|成交)(?:價量|量價|價格?|量)(?:近期)?異常|價量異常"
        r"|股價(?:變動|波動)幅度較大|(?:股價|成交量|成交價格)(?:有)?異常"
        r"|達(?:應)?公[布佈]注意資訊標準|達(?:應)?公[布佈]交易訊息標準"
    )
    # The standard par-value disclaimer mentions 每股盈餘 even in CB-only
    # filings. A mixed equity/CB filing with an EPS table is still eligible.
    monthly = re.search(r"最近一個?月|單月", body)
    if (re.search(r"可轉換|轉換公司債|可轉債|公司債", title)
            and not re.search(r"普通股|股票|股\(債\)|股價|股量", title)
            and not monthly):
        return False
    if "原上市地" in title and not monthly:
        return False
    if re.search(trigger, title):
        return True
    return bool(monthly and re.search(r"財務(?:業務)?資訊", body)
                and (re.search(trigger, body) or (
                    re.search(r"符合條款第5[13]款", body)
                    and re.search(r"證券交易所|證券櫃檯買賣中心|櫃買中心", body))))


def discovery_candidate(subject, detail=""):
    # Inspect potentially mixed CB/stock notices before deciding on inclusion.
    title = compact_text(normalize_for_parse(subject))
    return bool(subject_is_candidate(subject) or attention_disclosure(subject, detail)
                or re.search(r"注意交易|交易資訊標準|區別[暸瞭了]解|財務業務資訊"
                             r"|(?:櫃買中心|證交所|證券交易所).{0,12}(?:要求|通知).{0,15}財務", title))


def _mops_header(text):
    # Match the company/date/time columns, never a year or a stock code in
    # the subject. A malformed row must not inherit today's date on backfill.
    m = re.match(r"^\s*(\d{4})\s+(.+?)\s+((?:20\d{2}|\d{2,3})[/-]\d{1,2}[/-]\d{1,2})"
                 r"\s+(\d{1,2}:\d{2}(?::\d{2})?)\s+(.+)$", norm_text(text))
    if not m:
        return None
    ticker, name, stamp, clock, subject = m.groups()
    day = roc_to_iso(stamp)
    issue_time = clean_time(clock)
    try:
        datetime.strptime(day + " " + issue_time, "%Y-%m-%d %H:%M:%S")
    except ValueError:
        return None
    if day < MONITOR_START_DATE or not ordinary_ticker(ticker):
        return None
    return {"ticker": ticker, "name": clean_name(name), "publish_date": day,
            "publish_time": issue_time, "subject": subject}


def parse_candidate_row(row, source_keyword, *, fetch=True):
    text = row.get("text", "")
    meta = _mops_header(text)
    if not meta or not discovery_candidate(meta["subject"]):
        return None

    title = meta["subject"]
    if not attention_disclosure(title):
        if (re.search(r"流動比率|速動比率|負債比率", title)
                or pure_revenue_self_report_subject(title)):
            return None
    params = extract_detail_params(row.get("attrs", []), meta["ticker"],
                                   meta["publish_date"], meta["publish_time"])
    if fetch:
        detail, source_url, error = fetch_detail(params, timeout=(4, 10))
    else:
        detail, source_url, error = "", "", "detail_retry_pending"
    attention = attention_disclosure(title, detail)
    if not attention and not subject_is_candidate(title) and not error:
        return None
    text_to_parse = "\n".join((text, detail))
    return {
        **meta, "subject": text, "detail": detail, "market": "",
        "source": "mops_ajax", "source_url": source_url, "source_error": error,
        "match_reason": "attention_trading" if attention else "direct_self_report",
        **(attention_metrics(text_to_parse, meta['publish_date']) if attention
           else extract_metrics(text_to_parse)),
    }


TWSE_ATTENTION_URL = (
    "https://www.twse.com.tw/"
    "rwd/zh/announcement/notice"
)


def fetch_twse_attention_tickers(iso_date):
    params = {
        "response": "json",
        "startDate": iso_date.replace("-", ""),
        "endDate": iso_date.replace("-", ""),
    }

    try:
        response = S.get(
            TWSE_ATTENTION_URL,
            params=params,
            headers={
                "User-Agent":
                mops_headers()["User-Agent"]
            },
            timeout=(10, 25),
        )

        response.raise_for_status()
        data = response.json()

    except Exception as exc:
        return [], {
            "ok": False,
            "error": repr(exc),
        }

    tickers = []
    seen = set()
    rows = data.get("data") or []

    for row in rows:
        ticker = ""

        if isinstance(row, list):
            for cell in row[:4]:
                m = re.fullmatch(
                    r"\s*(\d{4})\s*",
                    str(cell or ""),
                )

                if (
                    m
                    and ordinary_ticker(m.group(1))
                ):
                    ticker = m.group(1)
                    break

        elif isinstance(row, dict):
            for key in (
                "Code",
                "證券代號",
                "股票代號",
                "代號",
            ):
                value = str(
                    row.get(key) or ""
                ).strip()

                if ordinary_ticker(value):
                    ticker = value
                    break

        if ticker and ticker not in seen:
            seen.add(ticker)
            tickers.append(ticker)

    return tickers, {
        "ok": True,
        "rows": len(rows),
        "tickers": len(tickers),
    }


def _backscan_days(today):
    """Cover late postings and revisit older days without assuming trading days."""
    from datetime import date, timedelta

    start = date.fromisoformat(MONITOR_START_DATE)
    recent = [today - timedelta(days=i) for i in range(4)]
    recent = [day for day in recent if day >= start]
    # The rotating cursor lives with the diagnostics, not in the sent ledger.
    # Repeating an interrupted day is safe: notices are keyed by release time.
    previous = load_json(ROOT / "data/self_reports.json", {})
    debug = previous.get("source_status", {}).get("mops", {}).get("debug", [])
    cursor = next((d.get("next_date") for d in debug if d.get("mode") == "backscan"), None)
    try:
        day = date.fromisoformat(cursor)
    except (ValueError, TypeError):
        day = start
    if recent and start < recent[-1]:
        if not start <= day < recent[-1]:
            day = start
        recent.append(day)
    return [day.isoformat() for day in recent], (day + timedelta(days=1)).isoformat()


def needs_detail(row):
    if row.get("match_reason") == "attention_trading":
        return not row.get("detail") or row.get("monthly_eps") is None or row.get("quarter_eps") is None
    # Some generic subjects only reveal the exchange trigger in the body.
    return bool(row.get("source_error") and re.search(
        r"區別[暸瞭了]解|財務業務資訊", compact_text(row.get("subject", "")))
        and not re.search(r"公司債|可轉債|原上市地|興櫃", row.get("subject", "")))


def fetch_mops_search(saved=None, feeds=(), retry_dates=()):
    """Bounded multi-day discovery, with per-notice retries and feed reconciliation."""
    saved = saved or {}
    dates, cursor = _backscan_days(now_tpe().date())
    if not dates:
        return {"ok": False, "items": [], "debug": [], "error": "before_monitor_start"}
    today = dates[0]
    # Retry failed official notices even after they age out of the daily scan.
    # Rotate the queue so a permanently unreadable page cannot starve others.
    previous = load_json(ROOT / "data/self_reports.json", {})
    debug = previous.get("source_status", {}).get("mops", {}).get("debug", [])
    queue = next((d.get("retry_dates", []) for d in debug if d.get("mode") == "backscan"), [])
    unresolved = {x.get('publish_date') for x in saved.values() if needs_detail(x)}
    backlog = sorted(d for d in unresolved.union(retry_dates) if d and MONITOR_START_DATE <= d < today)
    retries = list(dict.fromkeys(d for d in [*queue, *backlog] if d in backlog and d not in dates))
    dates = [*dates, *retries[:2]]
    scan_deadline = time.monotonic() + 45
    debug, rejected, pending, items = [], [], {}, {}
    observed = set()

    def scan(day, mode="daily_broad", keyword="", ticker=""):
        # A table header, a stale default page or a blocked page is NOT a
        # successful empty day. Only rows dated for this exact query count.
        payloads = query_payloads(day, keyword)
        if ticker:
            payloads = [dict(payloads[0], co_id=ticker)]
        elif day != today or keyword:
            payloads = payloads[:1]
        for base in reversed(MOPS_BASES):
            for idx, payload in enumerate(payloads, 1):
                if time.monotonic() >= scan_deadline:
                    return False
                audit = {"mode": mode, "date": day, "base": base, "payload": idx,
                         "keyword": keyword, "ticker": ticker}
                debug.append(audit)
                try:
                    rows = parse_rows(fetch_mops(base, payload, timeout=(4, 9)))
                except Exception as exc:
                    audit["error"] = repr(exc)
                    continue
                count = hits = 0
                for row in rows:
                    text = row.get("text", "")
                    meta = _mops_header(text)
                    if not meta:
                        if discovery_candidate(text):
                            rejected.append({"reason": "invalid_header", "date": day,
                                             "text": text[:240]})
                        continue
                    if meta["publish_date"] != day or (ticker and meta["ticker"] != ticker):
                        continue
                    count += 1
                    title = meta["subject"]
                    if not discovery_candidate(title):
                        continue
                    hits += 1
                    key = identity(meta)
                    old = saved.get(key, {})
                    # Revisit failed details. Never let a second filing for
                    # the same ticker hide a different publication time.
                    if (day != today and old and not needs_detail(old)
                            and (not attention_disclosure(title) or
                                 (old.get("detail") and old.get("monthly_eps") is not None))):
                        continue
                    if key not in pending or not pending[key][1].get("attrs"):
                        pending[key] = (mode, row, meta)
                audit.update(rows=len(rows), dated_rows=count, hits=hits)
                if count:
                    return True
        return False

    if scan(today):
        observed.add(today)
    else:
        for keyword in ("注意交易", "自行結算", "交易資訊標準", "異常"):
            scan(today, "keyword_fallback", keyword=keyword)

    # Target only missing or incomplete official feed notices. Querying
    # every issuer in the feeds scales with unrelated market activity.
    rescue = set()
    for feed in feeds:
        for item in feed.get("items", []):
            key, day = identity(item), item["publish_date"]
            if day > today or key in pending or not attention_disclosure(
                    item["subject"], item.get("detail", "")):
                continue
            if saved.get(key, {}).get("monthly_eps") is None:
                rescue.add((day, item["ticker"]))
    if today not in observed and time.monotonic() < scan_deadline:
        # Exchange lists are lookup hints, never treated as actual filings.
        tickers, status = fetch_twse_attention_tickers(today)
        debug.append({"mode": "twse_attention_rescue", **status})
        rescue.update((today, ticker) for ticker in tickers)

    for day, ticker in sorted(rescue, reverse=True):
        if time.monotonic() >= scan_deadline:
            break
        scan(day, "company_rescue", ticker=ticker)

    # Query weekdays first but include weekends. A failed historical
    # request cannot consume the dedicated detail-fetch budget.
    history_dates = sorted(dates[1:], key=lambda d: (d not in retries, datetime.fromisoformat(d).weekday() >= 5))
    for day in history_dates:
        if time.monotonic() >= scan_deadline:
            break
        if scan(day):
            observed.add(day)

    # Prioritize new attention filings over retries and voluntary reports.
    # Persist a placeholder if the time budget expires; later runs retry it.
    def priority(pair):
        key, (_, _, meta) = pair
        return (attention_disclosure(meta["subject"]), meta["publish_date"] == today,
                key not in saved, saved.get(key, {}).get("monthly_eps") is None,
                meta["publish_date"], meta["publish_time"])

    scan_exhausted = time.monotonic() >= scan_deadline
    detail_deadline = time.monotonic() + 90
    for key, (mode, row, meta) in sorted(pending.items(), key=priority, reverse=True):
        try:
            item = parse_candidate_row(row, mode, fetch=time.monotonic() < detail_deadline)
        except Exception as exc:
            rejected.append({"reason": repr(exc), "id": key})
            continue
        if item is not None:
            items[key] = item

    missing = [day for day in dates if day not in observed]
    incomplete = [key for key, item in items.items() if needs_detail(item)]
    debug.append({"mode": "backscan", "dates": dates, "next_date": cursor,
                  "retry_dates": retries[2:] + retries[:2],
                  "unverified_dates": missing, "incomplete_details": incomplete,
                  "scan_budget_exhausted": scan_exhausted,
                  "detail_budget_exhausted": time.monotonic() >= detail_deadline})
    return {"ok": today in observed, "rows": len(pending), "items": list(items.values()),
            "debug": debug, "rejected": rejected,
            "error": "" if today in observed else "mops_daily_scan_unverified"}


def row_all_text(row):
    parts = []

    if isinstance(row, dict):
        for key, value in row.items():
            if isinstance(
                value,
                (str, int, float),
            ):
                value = norm_text(value)

                if value:
                    parts.append(
                        f"{norm_text(key)} "
                        f"{value}"
                    )

    return "\n".join(parts)


def fetch_openapi(market, url):
    """TWSE uses Chinese columns. TPEx mixes English and Chinese columns."""
    result = {"market": market, "ok": False, "rows": [], "items": [], "error": ""}
    try:
        rows = get_json(url, timeout=(4, 12), tries=2)
    except Exception as exc:
        result["error"] = repr(exc)
        return result

    if isinstance(rows, dict):
        rows = next((rows[k] for k in ("data", "records", "result")
                     if isinstance(rows.get(k), list)), None)
    if not isinstance(rows, list):
        result["error"] = "response_is_not_list"
        return result

    result["rows"] = rows
    malformed = 0
    for row in rows:
        if not isinstance(row, dict):
            malformed += 1
            continue
        ticker = str(p(row, ["公司代號", "證券代號", "股票代號", "代號",
                             "SecuritiesCompanyCode", "CompanyCode", "Code"])).strip()
        subject = norm_text(p(row, ["主旨", "主旨 ", "Subject"]))
        # Date / 出表日期 is the snapshot date, often the day AFTER release.
        day = roc_to_iso(p(row, ["發言日期", "公告日期", "SpokeDate", "PublishDate"]))
        clock = clean_time(p(row, ["發言時間", "公告時間", "SpokeTime", "PublishTime"]))
        if not ticker or not subject or not day or not clock:
            malformed += 1
            continue
        try:
            datetime.strptime(day + " " + clock, "%Y-%m-%d %H:%M:%S")
        except ValueError:
            malformed += 1
            continue
        if not ordinary_ticker(ticker) or day < MONITOR_START_DATE:
            continue
        detail = row_all_text(row)
        if not discovery_candidate(subject, detail):
            continue
        attention = attention_disclosure(subject, detail)
        text = "\n".join((subject, detail))
        result["items"].append({
            "market": market, "ticker": ticker,
            "name": clean_name(p(row, ["公司名稱", "證券名稱", "名稱", "CompanyName"])),
            "publish_date": day, "publish_time": clock, "subject": subject,
            "detail": detail, "source": f"{market}_openapi", "source_url": url,
            "source_error": "",
            "match_reason": "attention_trading" if attention else "direct_self_report",
            **(attention_metrics(text, day) if attention else extract_metrics(text)),
        })
    result["ok"] = not malformed
    if malformed:
        result["error"] = f"invalid_announcement_rows:{malformed}"
    return result


def identity(item):
    return "|".join([
        str(item.get("ticker") or ""),
        str(item.get("publish_date") or ""),
        str(item.get("publish_time") or ""),
    ])


def canonical_sent_id(value):
    parts = str(value or "").split("|")

    return (
        "|".join(parts[:3])
        if len(parts) >= 3
        else str(value or "")
    )


def merge_item(old, new):
    # Keep the complete source together with its metrics and fingerprint.
    # Never graft numbers from another feed onto the cached text.
    if old and any(x.get('match_reason') == 'attention_trading' for x in (old, new)):
        def quality(row):
            return (bool(row.get('detail')), row.get('match_reason') == 'attention_trading',
                    row.get('monthly_eps') is not None, row.get('quarter_eps') is not None,
                    row.get('source') == 'mops_ajax', bool(row.get('source_url')))
        winner = new if quality(new) >= quality(old) else old
        return dict(winner, market=winner.get('market') or old.get('market') or new.get('market',''))

    out = dict(old)

    for key, value in new.items():
        if (
            value not in (None, "", [], {})
            and out.get(key) in (None, "", [], {})
        ):
            out[key] = value

    if new.get("source") == "mops_ajax":
        for key in (
            "name",
            "subject",
            "detail",
            "source",
            "source_url",
            "source_error",
            "match_reason",
        ):
            if new.get(key):
                out[key] = new[key]

    old_score = (
        int(old.get("monthly_eps") is not None)
        + int(old.get("quarter_eps") is not None)
    )

    new_score = (
        int(new.get("monthly_eps") is not None)
        + int(new.get("quarter_eps") is not None)
    )

    if new_score >= old_score:
        for key in (
            "monthly_eps",
            "monthly_eps_yoy",
            "monthly_period",
            "quarter_eps",
            "quarter_eps_yoy",
            "quarter_period",
            "monthly_eps_yoy_text",
            "quarter_eps_yoy_text",
            "eps_parse_status",
            "eps_parse_reason",
            "eps",
        ):
            if key in new:
                out[key] = new.get(key)

    return out


# Durable at-most-once reservation ledger. This branch is intentionally separate
# from main so another data publisher cannot overwrite notification reservations.
DELIVERY_BRANCH = "self-report-notifications"
DELIVERY_PATH = "data/self_reports_delivery.json"


def normalized_notice_id(value):
    parts = str(value or "").split("|")
    if len(parts) < 3:
        return str(value or "").strip()
    ticker, day, clock = (x.strip() for x in parts[:3])
    day = day.replace("/", "-")
    clock = clock.replace(":", "").zfill(6)
    return "|".join((ticker, day, clock))


def delivery_keys(item):
    from decimal import Decimal, InvalidOperation
    keys = {"notice:" + normalized_notice_id(identity(item))}
    # Same month and same monthly EPS remain one notification even if another
    # official source uses a different publication time or later fills Q EPS.
    period = str(item.get("monthly_period") or "").strip()
    if not is_correction(item) and re.fullmatch(r"20\d{2}-\d{2}", period):
        try:
            value = Decimal(str(item.get("monthly_eps")))
            if value.is_finite():
                eps = format(value.normalize(), "f") if value else "0"
                keys.add("monthly:" + str(item.get("ticker")) + "|" + period + "|" + eps)
        except (InvalidOperation, ValueError):
            pass
    return keys


def delivery_git(args, input_text=None, env=None, allowed=(0,)):
    import subprocess
    result = subprocess.run(["git", *args], cwd=ROOT, input=input_text,
                            text=True, capture_output=True, env=env, timeout=90)
    if result.returncode not in allowed:
        # Do not print credential-bearing remote URLs or API response contents.
        raise RuntimeError("Notification persistence: git " + args[0] + " failed (" + str(result.returncode) + ")")
    return result


def delivery_json_at(commit, path, required=False):
    result = delivery_git(["show", commit + ":" + path], allowed=(0,128))
    if result.returncode:
        if required:
            raise RuntimeError("Notification ledger missing; refusing to send")
        return {}
    try:
        value = json.loads(result.stdout)
        if not isinstance(value, dict): raise ValueError("not an object")
        return value
    except ValueError as exc:
        raise RuntimeError("Invalid persisted notification state; refusing to send") from exc


def delivery_commit(base, files, branch, message):
    """Build a commit with an isolated index; never reset or stash the working tree."""
    import tempfile
    with tempfile.TemporaryDirectory(prefix="self-report-index-") as td:
        env = os.environ.copy()
        env.update(GIT_INDEX_FILE=str(Path(td) / "index"),
                   GIT_AUTHOR_NAME="github-actions[bot]",GIT_COMMITTER_NAME="github-actions[bot]",
                   GIT_AUTHOR_EMAIL="41898282+github-actions[bot]@users.noreply.github.com",
                   GIT_COMMITTER_EMAIL="41898282+github-actions[bot]@users.noreply.github.com")
        delivery_git(["read-tree", base], env=env)
        for path, text in files.items():
            blob = delivery_git(["hash-object", "-w", "--stdin"], text, env).stdout.strip()
            delivery_git(["update-index", "--add", "--cacheinfo", "100644," + blob + "," + path], env=env)
        tree = delivery_git(["write-tree"], env=env).stdout.strip()
        commit = delivery_git(["commit-tree", tree, "-p", base], message + "\n", env).stdout.strip()
        pushed = delivery_git(["push", "origin", commit + ":refs/heads/" + branch], allowed=(0,1))
        if pushed.returncode == 0:
            return True
        # A transport timeout can occur after the server accepted a push. Check
        # the actual ref; do not turn a lost response into another send.
        remote = delivery_git(["ls-remote", "origin", "refs/heads/" + branch]).stdout.split()
        return bool(remote and remote[0] == commit)


def delivery_seed(items):
    # Refresh main without changing files being generated by this run.
    delivery_git(["fetch", "--quiet", "origin", "main"])
    base = delivery_git(["rev-parse", "FETCH_HEAD"]).stdout.strip()
    state = delivery_json_at(base, "data/self_reports_sent.json", required=True)
    remote_history = delivery_json_at(base, "data/self_reports_history.json").get("items", [])
    local = load_json(ROOT / "data/self_reports_sent.json", {})
    ids = {normalized_notice_id(x) for x in state.get("telegram_ids", []) + local.get("telegram_ids", [])}
    keys = {"notice:" + x for x in ids}
    for item in [*remote_history, *items]:
        if normalized_notice_id(identity(item)) in ids:
            keys.update(delivery_keys(item))
    return base, keys


def reserve_delivery(item=None, seed=None):
    """Reserve durably before Telegram; CAS retry handles overlapping jobs.

    item=None only migrates existing sent IDs; it never sends anything.
    Once reserved, timeout/crash is not retried automatically (at-most-once).
    """
    import uuid
    seed_base, seed_keys = seed
    wanted = delivery_keys(item) if item is not None else set()
    owner = str(os.getenv("GITHUB_RUN_ID") or "manual") + ":" + uuid.uuid4().hex
    for attempt in range(8):
        remote = delivery_git(["ls-remote", "--exit-code", "origin", "refs/heads/" + DELIVERY_BRANCH], allowed=(0,2))
        exists = remote.returncode == 0
        if exists:
            delivery_git(["fetch", "--quiet", "origin", "refs/heads/" + DELIVERY_BRANCH])
            base = delivery_git(["rev-parse", "FETCH_HEAD"]).stdout.strip()
            state = delivery_json_at(base, DELIVERY_PATH, required=True)
            if state.get("schema") != 1 or not isinstance(state.get("reserved"), dict):
                raise RuntimeError("Unsupported notification ledger; refusing to send")
        else:
            base = seed_base
            state = {"schema":1,"reserved":{}}
        reserved = state["reserved"]
        changed = not exists
        stamp = now_tpe().isoformat(timespec="seconds")
        for key in sorted(seed_keys):
            if key not in reserved:
                reserved[key] = {"status":"legacy_sent","recorded_at":stamp}
                changed = True
        already = bool(wanted.intersection(reserved))
        if wanted and not already:
            for key in sorted(wanted):
                reserved[key] = {"status":"reserved_before_send","owner":owner,"recorded_at":stamp}
            changed = True
        if not changed:
            return bool(wanted) and not already
        state["updated_at"] = stamp
        encoded = json.dumps(state, ensure_ascii=False, indent=2) + "\n"
        if delivery_commit(base, {DELIVERY_PATH:encoded}, DELIVERY_BRANCH, "state: reserve self-report notification"):
            return bool(wanted) and not already
        # Another run won the fast-forward race. Re-read it before deciding.
        time.sleep(min(attempt + 1, 3))
    raise RuntimeError("Notification reservation could not be persisted; no Telegram request sent")


def prepare_delivery(items):
    if not os.getenv("TELEGRAM_BOT_TOKEN", "").strip() or not os.getenv("TELEGRAM_CHAT_ID", "").strip():
        print("telegram secrets missing; notifications skipped")
        return None
    seed = delivery_seed(items)
    reserve_delivery(seed=seed)
    return seed


def commit_generated_data():
    """CAS-publish only this workflow's files, preserving unrelated updates."""
    paths = ["self_reports.json", "self_reports_history.json", "self_reports_sent.json",
             "quarterly_earnings.json", "quarterly_earnings_sent.json", "quarterly_earnings_history.json",
             "quarterly_earnings_events.json", "quarterly_opm.json", "quarterly_earnings_scan.json", "earnings_calendar.json", "eps_news_backup.json",
             "financial_backups.json", "financial_issuer_sites.json"]
    if os.getenv("OPM_BACKFILL_ONLY", "").lower() == "true":
        paths = ["quarterly_opm.json"]
    if os.getenv("SELF_REPORT_DATA_ONLY", "").lower() == "true":
        paths = ["self_reports.json", "self_reports_history.json", "self_reports_sent.json"]
    files = {"data/"+name:(ROOT/"data"/name).read_text(encoding="utf-8") for name in paths if (ROOT/"data"/name).exists()}
    if not files:
        return
    for attempt in range(8):
        delivery_git(["fetch", "--quiet", "origin", "main"])
        base = delivery_git(["rev-parse", "FETCH_HEAD"]).stdout.strip()
        merged = dict(files)
        hp, sp = "data/self_reports_history.json", "data/self_reports.json"
        if hp in merged and sp in merged:
            remote = delivery_json_at(base, hp)
            local = json.loads(merged[hp])
            if (remote.get("updated_at", "") > local.get("updated_at", "")
                    or (remote.get("updated_at") == local.get("updated_at")
                        and remote.get("version", "") > local.get("version", ""))):
                merged.pop(hp)
                merged.pop(sp)
        # Never discard sent IDs another publisher has already committed.
        for path in ("data/self_reports_sent.json", "data/quarterly_earnings_sent.json"):
            if path not in merged: continue
            local = json.loads(merged[path]);remote = delivery_json_at(base, path)
            for key in ("ids", "telegram_ids", "telegram_attempted_ids"):
                if key in local or key in remote:
                    local[key] = sorted(set(local.get(key, [])) | set(remote.get(key, [])))
            merged[path] = json.dumps({**remote, **local}, ensure_ascii=False, indent=2)+"\n"
        if delivery_commit(base, merged, "main", "data: self reports and quarterly earnings update"):
            print("Generated self-report/earnings data published")
            return
        time.sleep(min(attempt+1,3))
    raise RuntimeError("Unable to publish generated data; notification reservations remain safely stored")


def send_telegram(
    title,
    message,
    url,
):
    token = os.getenv(
        "TELEGRAM_BOT_TOKEN",
        "",
    ).strip()

    chat_id = os.getenv(
        "TELEGRAM_CHAT_ID",
        "",
    ).strip()

    if not token or not chat_id:
        print(
            "telegram secrets "
            "missing; skip"
        )
        return False

    try:
        response = S.post(
            (
                "https://api.telegram.org/"
                f"bot{token}/sendMessage"
            ),
            data={
                "chat_id": chat_id,
                "text": f"{title}\n{message}",
                "disable_web_page_preview": True,
                "reply_markup": json.dumps(
                    {
                        "inline_keyboard": [[
                            {
                                "text": "開啟台股市場監測",
                                "url": url,
                            }
                        ]]
                    },
                    ensure_ascii=False,
                ),
            },
            timeout=30,
        )

        response.raise_for_status()

        return bool(
            response.json().get("ok")
        )

    except Exception as exc:
        print(
            "telegram failed",
            repr(exc),
        )
        return False


def eps_amount(value):
    from decimal import Decimal
    raw = format(Decimal(str(value)), 'f')
    return raw if len(raw.partition('.')[2]) > 2 else f'{value:.2f}'


def eps_line(item, kind):
    period = item.get(
        kind + "_period"
    )

    label = (
        period
        + (
            " 單月 EPS"
            if kind == "monthly"
            else " 單季 EPS"
        )
        if period
        else (
            "單月 EPS"
            if kind == "monthly"
            else "單季 EPS"
        )
    )

    value = item.get(
        kind + "_eps"
    )

    growth = item.get(
        kind + "_eps_yoy"
    )

    value_text = (
        f"{eps_amount(value)} 元"
        if value is not None
        else "未取得"
    )

    growth_text = (
        f"{growth:+.2f}%"
        if growth is not None
        else item.get(
            kind + "_eps_yoy_text"
        )
        or "未取得"
    )

    return (
        f"{label}：{value_text}"
        f"｜與去年同期增減："
        f"{growth_text}"
    )



def _previous_quarter_from_month_period(month_period):
    m = re.fullmatch(r"(20\d{2})-(\d{2})", str(month_period or ""))
    if not m:
        return ""
    year = int(m.group(1))
    month = int(m.group(2))
    if not 1 <= month <= 12:
        return ""
    current_q = (month - 1) // 3 + 1
    if current_q == 1:
        return f"{year - 1}-Q4"
    return f"{year}-Q{current_q - 1}"


def _previous_year_same_quarter(period):
    m = re.fullmatch(r"(20\d{2})-Q([1-4])", str(period or ""))
    if not m:
        return ""
    return f"{int(m.group(1)) - 1}-Q{m.group(2)}"


def _quarterly_single_eps_from_history(rows_by_key, ticker, period):
    row = rows_by_key.get((ticker, period))
    if not row:
        return None

    q = int(period[-1])
    if row.get("single_eps") is not None:
        return _number(row.get("single_eps"))

    current = _number(row.get("cum_eps"))
    if current is None:
        return None

    if q == 1:
        return current

    year = int(period[:4])
    prev_period = f"{year}-Q{q - 1}"
    prev = rows_by_key.get((ticker, prev_period))
    if not prev:
        return None

    prev_cum = _number(prev.get("cum_eps"))
    if prev_cum is None:
        return None

    return round(current - prev_cum, 6)


def _load_quarterly_eps_rows():
    path = ROOT / "data/quarterly_earnings_history.json"
    data = load_json(path, {"rows": []})
    rows = data.get("rows", []) if isinstance(data, dict) else []
    return {
        (str(row.get("ticker") or ""), str(row.get("period") or "")): row
        for row in rows
        if isinstance(row, dict) and row.get("ticker") and row.get("period")
    }


def _ensure_quarterly_eps_rows(ticker, periods, rows_by_key):
    needed = set()
    for period in periods:
        if not period:
            continue
        needed.add(period)
        if int(period[-1]) > 1:
            needed.add(f"{period[:4]}-Q{int(period[-1]) - 1}")

    complete = all((ticker, period) in rows_by_key for period in needed)
    if complete:
        return rows_by_key

    try:
        from update_quarterly_earnings import backfill_history

        targets = {period: {ticker} for period in needed}
        backfill_history(rows_by_key, needed, targets)
    except Exception as exc:
        print(
            "quarter EPS fallback failed",
            ticker,
            type(exc).__name__,
        )

    return rows_by_key


def enrich_direct_self_report_quarter_eps(items):
    """Add only prior-quarter EPS + YoY to voluntary self-reports.

    Existing attention-trading parsing is untouched.  Official quarterly
    earnings history is used; when the cache lacks a required period, the
    existing official MOPS quarterly backfill helper is called.
    """
    direct_items = [
        item
        for item in items
        if item.get("match_reason") == "direct_self_report"
        and item.get("monthly_eps") is not None
    ]
    if not direct_items:
        return

    rows_by_key = _load_quarterly_eps_rows()

    for item in direct_items:
        period = _previous_quarter_from_month_period(item.get("monthly_period"))
        if not period:
            continue

        yoy_period = _previous_year_same_quarter(period)
        rows_by_key = _ensure_quarterly_eps_rows(
            str(item.get("ticker") or ""),
            (period, yoy_period),
            rows_by_key,
        )

        current_eps = _quarterly_single_eps_from_history(
            rows_by_key,
            str(item.get("ticker") or ""),
            period,
        )
        last_year_eps = _quarterly_single_eps_from_history(
            rows_by_key,
            str(item.get("ticker") or ""),
            yoy_period,
        )

        if current_eps is None:
            continue

        item["quarter_period"] = period
        item["quarter_eps"] = current_eps
        item["quarter_eps_yoy"] = None
        item["quarter_eps_yoy_text"] = ""

        if last_year_eps not in (None, 0):
            yoy = (current_eps / last_year_eps - 1.0) * 100.0
            if math.isfinite(yoy):
                item["quarter_eps_yoy"] = yoy
                item["quarter_eps_yoy_text"] = f"{yoy:+.2f}%"

def notify_self_report_batch(fresh, saved, all_candidates, telegram_sent, today):
    """One notification per update, preserving the existing durable reservations."""
    candidates = {}
    visible = {identity(row) for row in list_visible_self_reports(all_candidates)}
    for item in fresh:
        if identity(item) not in visible:
            continue
        full_item = saved.get(identity(item), item)
        base_key = identity(full_item)
        if (not attention_report_for_site(full_item) or not valid_eps_item(full_item)
                or str(full_item.get('publish_date') or '') != today
                or base_key in telegram_sent):
            continue
        candidates[base_key] = full_item
    if not candidates:
        return telegram_sent
    seed = prepare_delivery(all_candidates)
    if seed is None:
        return telegram_sent
    pending = []
    entries = []
    for key, item in candidates.items():
        # Render before reserving; malformed items must not consume a delivery ID.
        entry = push_text(item)
        if reserve_delivery(item, seed):
            pending.append(key)
            entries.append(entry)
    if entries and send_digest(
            os.getenv('TELEGRAM_BOT_TOKEN', '').strip(),
            os.getenv('TELEGRAM_CHAT_ID', '').strip(),
            f'📌 自結公布彙整｜{today}｜{len(entries)} 筆',
            entries, SITE_URL + '?' + urlencode({'page': 'selfReports', 'date': today})):
        telegram_sent.update(pending)
    return telegram_sent


def push_text(item):
    lines = [
        (
            f"{item.get('name') or item['ticker']} "
            f"{item['ticker']}"
        ),
    ]

    if is_correction(item):
        lines[0] += "（更正）"
    if item.get("cumulative_self_report"):
        lines.append(f"{item.get('quarter_period')} 單季 EPS：{item['quarter_eps']:.2f} 元（累計自結換算）")
    elif item.get("match_reason") == "direct_self_report":
        monthly_period = item.get("monthly_period")
        monthly_label = (
            f"{monthly_period} 單月 EPS"
            if monthly_period
            else "單月 EPS"
        )
        monthly_value = item.get("monthly_eps")
        monthly_value_text = (
            f"{monthly_value:.2f} 元"
            if monthly_value is not None
            else "未公布"
        )
        monthly_growth = item.get("monthly_eps_yoy")
        monthly_growth_text = (
            f"{monthly_growth:+.2f}%"
            if monthly_growth is not None
            else item.get("monthly_eps_yoy_text") or "未公布"
        )
        lines.append(
            f"{monthly_label}：{monthly_value_text}"
            f"｜與去年同期增減：{monthly_growth_text}"
        )

        quarter_period = item.get("quarter_period")
        quarter_label = (
            f"{quarter_period} 上一季 EPS"
            if quarter_period
            else "上一季 EPS"
        )
        quarter_value = item.get("quarter_eps")
        quarter_value_text = (
            f"{quarter_value:.2f} 元"
            if quarter_value is not None
            else "未公布"
        )
        quarter_growth = item.get("quarter_eps_yoy")
        quarter_growth_text = (
            f"{quarter_growth:+.2f}%"
            if quarter_growth is not None
            else item.get("quarter_eps_yoy_text") or "未公布"
        )
        lines.append(
            f"{quarter_label}：{quarter_value_text}"
            f"｜與去年同期增減：{quarter_growth_text}"
        )
    else:
        lines.append(
            eps_line(
                item,
                "monthly",
            )
        )

        if item.get("previous_month_eps") is not None:
            lines.append(f"{item['previous_month_period']} 前月 EPS：{eps_amount(item['previous_month_eps'])} 元")
        if item.get("quarter_eps") is not None:
            lines.append(
                eps_line(
                    item,
                    "quarter",
                )
            )

    if item.get('source') == 'news_backup':
        lines.append(item.get('source_label', '新聞備援'))
        lines.append(item.get('source_url', ''))
    return "\n".join(lines)


def valid_eps_item(item):
    # 注意交易自結：單月 EPS 成功就收錄，不要求上一季 EPS
    if (
        item.get("match_reason")
        == "attention_trading"
    ):
        return item.get("monthly_eps") is not None and bool(item.get("monthly_period"))

    # 公司主動公布自行結算損益：
    # 只要有明確單月 EPS 即可
    if (
        item.get("match_reason")
        == "direct_self_report"
    ):
        return (
            item.get("monthly_eps") is not None
            or (item.get("eps_parse_status") == "direct_quarter" and item.get("quarter_eps") is not None)
        )

    return (
        item.get("monthly_eps")
        is not None
        and item.get("quarter_eps")
        is not None
    )


def attention_report_for_site(item):
    """Only attention-triggered financial self-reports belong to the prediction page.

    Keep unrelated voluntary monthly self-report filings in history and
    diagnostics for other consumers; never promote them to prediction cards.
    """
    return bool(item.get('match_reason') == 'attention_trading'
                and item.get('source') != 'news_backup'
                and (valid_eps_item(item) or visible_unparsed_self_report(item)))


def visible_unparsed_self_report(item):
    """Keep unresolved monthly tables visible but never broadcast guessed EPS."""
    detail = normalize_for_parse(item.get('detail') or '')
    return bool(item.get('publish_date')
                and re.search(attention_eps.MONTH, detail)
                and re.search(r'財務(?:業務)?資訊|營業收入|自結損益', detail))


def diagnostic_entry(item):
    return {
        "ticker": item.get("ticker", ""),
        "name": item.get("name", ""),
        "publish_date": item.get(
            "publish_date",
            "",
        ),
        "publish_time": item.get(
            "publish_time",
            "",
        ),
        "subject": item.get("subject", ""),
        "source": item.get("source", ""),
        "match_reason": item.get("match_reason", ""),
        "source_error": item.get(
            "source_error",
            "",
        ),
        "eps_parse_status": item.get(
            "eps_parse_status",
            "",
        ),
        "eps_parse_reason": item.get(
            "eps_parse_reason",
            "",
        ),
        "monthly_eps": item.get("monthly_eps"),
        "quarter_eps": item.get("quarter_eps"),
    }


def reparse_official_self_reports_incrementally(items):
    """Correct legacy EPS once; only reparse changed/new notices thereafter.

    A content fingerprint is deliberately computed on the exact text sent to
    extract_metrics, not the summary or scrape timestamp. Never stamp an
    empty notice or a news-backup record, and never alter push reservations.
    """
    counters = {"examined": 0, "reparsed": 0, "cached": 0,
                "empty": 0, "news_skipped": 0, "updated": 0}
    for item in items:
        if item.get('source') == 'news_backup':
            counters['news_skipped'] += 1
            continue
        counters['examined'] += 1
        parse_text = "\n".join(
            x for x in (item.get('subject') or '', item.get('detail') or '')
            if x
        )
        if not parse_text.strip():
            counters['empty'] += 1
            continue
        fingerprint = hashlib.sha256(parse_text.encode('utf-8')).hexdigest()
        if (item.get(EPS_PARSE_REVISION_KEY) == EPS_PARSE_REVISION
                and item.get(EPS_PARSE_FINGERPRINT_KEY) == fingerprint):
            counters['cached'] += 1
            continue

        attention = attention_disclosure(item.get('subject'), item.get('detail'))
        item['match_reason'] = 'attention_trading' if attention else 'direct_self_report'
        parsed = (attention_metrics(parse_text, item.get('publish_date'))
                  if attention else extract_metrics(parse_text))
        if attention:
            for field in ('cumulative_self_report','cumulative_eps_pending','cumulative_period_pending'):
                item.pop(field, None)
            if parsed.get('monthly_eps') is not None:
                item['source_error'] = ''
        counters['reparsed'] += 1
        old_score = int(item.get('monthly_eps') is not None) + int(item.get('quarter_eps') is not None)
        new_score = int(parsed.get('monthly_eps') is not None) + int(parsed.get('quarter_eps') is not None)
        if attention or new_score >= old_score:
            changed = any(item.get(key) != value for key, value in parsed.items())
            item.update(parsed)
            counters['updated'] += int(changed)
        # Even when the legacy score wins, remember this verified attempt:
        # a future source change or parser revision will trigger a fresh check.
        item[EPS_PARSE_REVISION_KEY] = EPS_PARSE_REVISION
        item[EPS_PARSE_FINGERPRINT_KEY] = fingerprint
    return counters


def is_correction(item):
    return bool(re.search(r'更正|更新|修正', compact_text(item.get('subject'))))


def list_visible_self_reports(all_candidates):
    """Keep all versions in history. Suppress earlier same-day originals only."""
    selected = []
    by_period = {}
    for row in all_candidates:
        for key in ('previous_month_eps', 'previous_month_period', 'previous_month_source_url'):
            row.pop(key, None)
    for row in sorted(filter(attention_report_for_site, all_candidates),
                      key=lambda x: (x['publish_date'], x.get('publish_time',''), x['ticker'])):
        if is_correction(row):
            earlier = [old for old in selected if old['ticker'] == row['ticker']
                       and old['publish_date'] == row['publish_date']]
            matches = [old for old in earlier if old.get('monthly_period') == row.get('monthly_period')]
            if not matches and len(earlier) == 1 and earlier[0].get('monthly_eps') == row.get('monthly_eps'):
                # Correction of the period labels themselves.
                matches = earlier
            for old in matches:
                selected.remove(old)
        selected.append(row)
    # Use only a previously published, adjacent calendar month for this issuer.
    # A missing month, last year's comparison and voluntary YTD are never substitutes.
    for row in selected:
        period = row.get('monthly_period')
        if not period or row.get('monthly_eps') is None:
            continue
        year, month = map(int, period.split('-'))
        prior = f'{year-1}-12' if month == 1 else f'{year}-{month-1:02d}'
        prev = by_period.get((row['ticker'], prior))
        if prev:
            row.update(previous_month_period=prior, previous_month_eps=prev['monthly_eps'],
                       previous_month_source_url=prev.get('source_url',''))
        by_period[row['ticker'], period] = row
    return selected[::-1]


def attention_diagnostics(items):
    pending = [diagnostic_entry(x) for x in items if x.get('match_reason') == 'attention_trading'
               and (x.get('monthly_eps') is None or x.get('quarter_eps') is None)]
    return {'attention_pending': pending, 'attention_pending_count': len(pending)}


def scan_coverage(previous, mops, stamp):
    """A failed or skipped daily scan is not evidence of zero filings.

    Only broad dated results cover a day. After an evening provisional
    settlement, require a fresh next-day scan to pick up late filings.
    """
    from datetime import date, timedelta
    today = stamp.date()
    start = date.fromisoformat(previous.get("start", today.isoformat()))
    verified = set(previous.get("verified_dates", []))
    provisional = None
    for audit in mops.get("debug", []):
        if audit.get("mode") != "daily_broad" or not audit.get("dated_rows"):
            continue
        day = date.fromisoformat(audit["date"])
        if start <= day < today:
            verified.add(day.isoformat())
        elif day == today and stamp.hour >= 20:
            provisional = day.isoformat()
    missing = [(start + timedelta(days=i)).isoformat() for i in range((today-start).days)]
    return dict(start=start.isoformat(), verified_dates=sorted(verified),
                retry_dates=[d for d in missing if d not in verified], provisional=provisional)


def main():
    history_path = (
        ROOT
        / "data/self_reports_history.json"
    )

    sent_path = (
        ROOT
        / "data/self_reports_sent.json"
    )

    old = load_json(
        history_path,
        {},
    )

    saved = {}

    for item in old.get(
        "items",
        [],
    ):
        if (
            str(
                item.get(
                    "publish_date"
                )
                or ""
            )
            < MONITOR_START_DATE
        ):
            continue

        saved[
            identity(item)
        ] = item

    openapi_started = time.perf_counter()
    twse_result = fetch_openapi(
        "twse",
        TWSE_NEWS,
    )

    tpex_result = fetch_openapi(
        "tpex",
        TPEX_NEWS,
    )
    print(
        "TIMING official_openapi",
        f"{time.perf_counter() - openapi_started:.2f}s",
    )

    mops_started = time.perf_counter()
    try:
        mops = fetch_mops_search(saved, (twse_result, tpex_result),
                                 old.get("scan_coverage", {}).get("retry_dates", []))

        print(
            "MOPS AJAX",
            "rows",
            mops.get("rows"),
            "candidates",
            len(
                mops.get(
                    "items",
                    [],
                )
            ),
        )

    except Exception as exc:
        mops = {
            "ok": False,
            "rows": 0,
            "items": [],
            "debug": [],
            "rejected": [],
            "error": repr(exc),
        }

        print(
            "MOPS AJAX failed",
            repr(exc),
        )

    print(
        "TIMING mops_search",
        f"{time.perf_counter() - mops_started:.2f}s",
    )

    fresh_map = {}

    for source in (
        mops,
        twse_result,
        tpex_result,
    ):
        for item in source.get(
            "items",
            [],
        ):
            key = identity(item)

            fresh_map[key] = (
                merge_item(
                    fresh_map[key],
                    item,
                )
                if key in fresh_map
                else item
            )

    fresh = list(
        fresh_map.values()
    )

    for item in fresh:
        key = identity(item)

        saved[key] = (
            merge_item(
                saved[key],
                item,
            )
            if key in saved
            else item
        )

    all_candidates = list(
        saved.values()
    )

    # First deployment audits legacy EPS once; daily runs reuse unchanged
    # notices. This step never fetches historical notices from the network.
    parse_started = time.perf_counter()
    eps_parse_stats = reparse_official_self_reports_incrementally(all_candidates)
    print('EPS incremental audit', eps_parse_stats,
          'elapsed', f'{time.perf_counter() - parse_started:.2f}s')

    enrich_cumulative_self_reports(all_candidates)

    # Voluntary self-reports use only values published in the announcement.
    # Missing comparison / prior-quarter values remain unpublished.

    # Official single-month data takes priority; news fills only missing company-periods.
    official = [x for x in all_candidates if x.get('source') != 'news_backup']
    occupied = {(x.get('ticker'), x.get('monthly_period')) for x in official if x.get('monthly_eps') is not None}
    backup_by_period = {(x.get('ticker'),x.get('monthly_period')):x for x in all_candidates if x.get('source') == 'news_backup'}
    for item in monthly_fallback(official):
        key = (item['ticker'],item['monthly_period'])
        # Preserve the first detected publication identity across repeat news syndication.
        if key not in backup_by_period:
            backup_by_period[key] = item
            fresh.append(item)
            saved[identity(item)] = item
    all_candidates = official + [x for key,x in backup_by_period.items() if key not in occupied]
    all_candidates.sort(
        key=lambda item: (
            item.get(
                "publish_date",
                "",
            ),
            item.get(
                "publish_time",
                "",
            ),
            item.get(
                "ticker",
                "",
            ),
        ),
        reverse=True,
    )

    display_items = list_visible_self_reports(all_candidates)

    parse_failed = [
        diagnostic_entry(item)
        for item in all_candidates
        if (
            not valid_eps_item(item)
            and (item.get('match_reason') == 'attention_trading'
                 or subject_is_candidate(item.get("subject", "")))
        )
    ]

    sent_data = load_json(
        sent_path,
        {},
    )

    legacy_pushover_ids = [
        canonical_sent_id(x)
        for x in sent_data.get(
            "ids",
            [],
        )
        if canonical_sent_id(x)
    ]

    telegram_sent = {
        canonical_sent_id(x)
        for x in sent_data.get(
            "telegram_ids",
            [],
        )
        if canonical_sent_id(x)
    }

    now = now_tpe()
    today = now.date().isoformat()

    telegram_sent = notify_self_report_batch(
        fresh, saved, all_candidates, telegram_sent, today
    )

    updated_at = (
        now_tpe().isoformat(
            timespec="minutes"
        )
    )

    coverage = scan_coverage(old.get("scan_coverage", {}), mops, now)
    save_json(
        history_path,
        {
            "scan_coverage": coverage,
            "updated_at": updated_at,
            "version": VERSION,
            "monitor_start_date":
                MONITOR_START_DATE,
            "candidate_count":
                len(all_candidates),
            "parsed_count":
                sum(valid_eps_item(x) for x in display_items),
            "parse_failed_count":
                len(parse_failed),
            "parse_failed":
                parse_failed,
            "items":
                all_candidates,
        },
    )

    save_json(
        sent_path,
        {
            "updated_at":
                updated_at,
            "ids":
                legacy_pushover_ids[
                    -2000:
                ],
            "telegram_ids":
                list(
                    telegram_sent
                )[-2000:],
        },
    )

    save_json(
        ROOT
        / "data/self_reports.json",
        {
            "updated_at":
                updated_at,
            "monitor_start_date":
                MONITOR_START_DATE,
            "filter_version":
                VERSION,
            "source_mode":
                (
                    "MOPS daily and rolling backscan + TWSE/TPEx announcement feeds "
                    "+ company rescue; attention disclosures only"
                ),
            "diagnostics": {
                "scan_coverage": coverage,
                **attention_diagnostics(all_candidates),
                "candidate_count":
                    len(all_candidates),
                "parsed_count":
                    sum(valid_eps_item(x) for x in display_items),
                "parse_failed_count":
                    len(parse_failed),
                "parse_failed":
                    parse_failed,
            },
            "source_status": {
                "mops": {
                    "ok":
                        mops.get(
                            "ok",
                            False,
                        ),
                    "rows":
                        mops.get(
                            "rows",
                            0,
                        ),
                    "self_reports":
                        len(
                            mops.get(
                                "items",
                                [],
                            )
                        ),
                    "debug":
                        mops.get(
                            "debug",
                            [],
                        ),
                    "rejected":
                        mops.get(
                            "rejected",
                            [],
                        ),
                    "error":
                        mops.get(
                            "error",
                            "",
                        ),
                },
                "twse": {
                    "ok":
                        twse_result.get(
                            "ok",
                            False,
                        ),
                    "rows":
                        len(
                            twse_result.get(
                                "rows",
                                [],
                            )
                        ),
                    "self_reports":
                        len(
                            twse_result.get(
                                "items",
                                [],
                            )
                        ),
                    "error":
                        twse_result.get(
                            "error",
                            "",
                        ),
                },
                "tpex": {
                    "ok":
                        tpex_result.get(
                            "ok",
                            False,
                        ),
                    "rows":
                        len(
                            tpex_result.get(
                                "rows",
                                [],
                            )
                        ),
                    "self_reports":
                        len(
                            tpex_result.get(
                                "items",
                                [],
                            )
                        ),
                    "error":
                        tpex_result.get(
                            "error",
                            "",
                        ),
                },
            },
            "items":
                display_items,
        },
    )

    print(
        "self reports",
        "candidates",
        len(all_candidates),
        "parsed",
        sum(valid_eps_item(x) for x in display_items),
        "parse_failed",
        len(parse_failed),
        "fresh",
        len(fresh),
        "version",
        VERSION,
    )


if __name__ == "__main__":
    import sys
    if "--commit-data" in sys.argv:
        commit_generated_data()
    else:
        main()
