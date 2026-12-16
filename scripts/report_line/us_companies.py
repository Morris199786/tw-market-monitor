"""Who benefits and who may be hurt, with Chinese company names, for the US news items.

Each event in data/us_daily_news.json may carry an optional list:

  "companies": [
    {"ticker": "STM",  "name": "意法半導體", "role": "benefit", "note": "拿到AWS多年期雷射長約"},
    {"ticker": "COHR", "name": "Coherent",   "role": "hurt",    "note": "AWS雷射訂單可能被分走"},
    {"ticker": "AMZN", "name": "亞馬遜",     "role": "related", "note": "簽約方"}
  ]

role is benefit（受惠）, hurt（可能受衝擊）or related（連帶觀察，方向未定）. name and
note are optional. Events without the list still render: their "tickers" show
as 相關公司 with names from assets/us_ticker_names.json. "tickers" stays the
required field, so older readers keep working.

LINE, Telegram, the PDF and the site all go through these rules.
"""
import json
import re
from pathlib import Path

ROOT = Path(__file__).resolve().parents[2]
NAMES_PATH = ROOT / 'assets' / 'us_ticker_names.json'
ROLES = ('benefit', 'hurt', 'related')
ROLE_LABEL = {'benefit': '受惠', 'hurt': '可能受衝擊', 'related': '連帶觀察'}
ROLE_ICON = {'benefit': '👍', 'hurt': '⚠️', 'related': '👀'}
# Chat messages (LINE, Telegram) use plain marks and short labels so the three lines line up.
CHAT_MARK = {'benefit': ('▲', '受惠'), 'hurt': ('▼', '受衝擊'), 'related': ('○', '觀察'), None: ('○', '相關')}
LEGACY_LABEL = '相關公司'
MARKET = {'KS': '韓股', 'KQ': '韓股', 'T': '日股', 'TW': '台股', 'TWO': '台股', 'HK': '港股'}
# Short tickers that are also everyday words; they are only annotated when the event lists them.
AMBIGUOUS = {'COST', 'NET', 'ARM', 'ANT', 'CRM', 'MOD', 'APO', 'BKV', 'CLS', 'TGT'}

_names = None


def names():
    global _names
    if _names is None:
        try:
            raw = json.loads(NAMES_PATH.read_text(encoding='utf-8'))
            _names = {k: v for k, v in raw.items() if not k.startswith('_') and isinstance(v, str) and v.strip()}
        except (OSError, ValueError):
            _names = {}
    return _names


def name_of(ticker, given=''):
    given = ' '.join(str(given or '').split())
    return given or names().get(str(ticker), '')


def label(ticker, given=''):
    """「意法半導體 STM」, 「SK海力士 韓股」, 「Meta」, or the bare ticker when no name is known."""
    ticker = str(ticker).strip()
    name = name_of(ticker, given)
    if '.' in ticker:
        code, suffix = ticker.rsplit('.', 1)
        market = MARKET.get(suffix.upper())
        if market:
            return f'{name} {market}' if name else f'{market} {code}'
    if not name:
        return ticker
    if name.upper() == ticker.upper():
        return name
    if not re.fullmatch(r'[A-Z0-9.\-]+', ticker):
        return name  # a free-text entry such as "SK Hynix"
    return f'{name} {ticker}'


def companies(event):
    """Normalised list of {ticker, name, role, note, label}."""
    out, seen = [], set()
    listed = event.get('companies')
    if isinstance(listed, list) and listed:
        for c in listed:
            if not isinstance(c, dict) or not str(c.get('ticker', '')).strip():
                continue
            t = str(c['ticker']).strip()
            if t in seen:
                continue
            seen.add(t)
            role = c.get('role') if c.get('role') in ROLES else 'related'
            note = ' '.join(str(c.get('note') or '').split())
            out.append({'ticker': t, 'name': name_of(t, c.get('name')), 'role': role, 'note': note,
                        'label': label(t, c.get('name'))})
        if out:
            return out
    for t in event.get('tickers') or []:
        t = str(t).strip()
        if t and t not in seen:
            seen.add(t)
            out.append({'ticker': t, 'name': name_of(t), 'role': None, 'note': '', 'label': label(t)})
    return out


def groups(event):
    """[(role, 中文標題, [company, ...])] in the order 受惠, 可能受衝擊, 連帶觀察; role None = no roles given."""
    cs = companies(event)
    if cs and cs[0]['role'] is None:
        return [(None, LEGACY_LABEL, cs)]
    return [(r, ROLE_LABEL[r], [c for c in cs if c['role'] == r]) for r in ROLES if any(c['role'] == r for c in cs)]


def joined(items, with_notes=True):
    """「捷普 JBL（財報優於預期）；偉創力 FLEX、天弘 CLS（同業間接受惠）」.

    Companies that share a note are listed together with the note once; groups with different notes are split by 「；」.
    """
    parts, i = [], 0
    while i < len(items):
        j = i
        while j + 1 < len(items) and items[j + 1]['note'] == items[i]['note']:
            j += 1
        run = '、'.join(c['label'] for c in items[i:j + 1])
        note = items[i]['note'] if with_notes else ''
        parts.append(f'{run}（{note}）' if note else run)
        i = j + 1
    return ('；' if with_notes and any(c['note'] for c in items) else '、').join(parts)


def lines(event, icons=True, chat=False):
    """One line per role. chat=True gives 「▲ 受惠：」「▼ 受衝擊：」「○ 觀察：」 for LINE and Telegram."""
    out = []
    for role, title, items in groups(event):
        if chat:
            mark, short_title = CHAT_MARK[role]
            out.append(f'{mark} {short_title}：{joined(items)}')
            continue
        icon = (ROLE_ICON.get(role, '🏷️') + ' ') if icons else ''
        out.append(f'{icon}{title}：{joined(items)}')
    return out


def short(event, limit=3):
    """Short page-header text: the companies that benefit (or the first ones listed)."""
    gs = groups(event)
    if not gs:
        return ''
    items = gs[0][2][:limit]
    return '、'.join(c['name'] or c['ticker'] for c in items)


def annotate(text, event=None):
    """Put the Chinese name in front of a bare ticker in running text: 「CLS +6.9%」→「天弘 CLS +6.9%」.

    Tickers already next to their name (「意法半導體（STM）」「Coherent（COHR）」) are left alone.
    """
    text = str(text)
    table = dict(names())
    for c in companies(event or {}):
        if c['name']:
            table[c['ticker']] = c['name']
    own = {c['ticker'] for c in companies(event or {})}
    keys = [k for k in table if re.fullmatch(r'[A-Z0-9.]+', k) and table[k].upper() != k.upper()
            and (k in own or (len(k) >= 3 and k not in AMBIGUOUS and not k.isdigit()))]
    if not keys:
        return text
    pattern = re.compile(r'(?<![A-Za-z0-9.])(' + '|'.join(re.escape(k) for k in sorted(keys, key=len, reverse=True)) + r')(?![A-Za-z0-9])')

    def repl(m):
        t = m.group(1)
        name = table[t]
        variants = {name, name.replace('ADR', ''), name.split(' ')[0]}
        before = text[max(0, m.start() - len(name) - 4):m.start()]
        after = text[m.end():m.end() + len(name) + 3]
        if any(v and (v in before or v in after) for v in variants):
            return t
        return f'{name} {t}'

    return pattern.sub(repl, text)


def strip_presentation(events):
    """Events without the companies field, to tell a real news change from a label fix."""
    return [{k: v for k, v in e.items() if k != 'companies'} for e in events or []]
