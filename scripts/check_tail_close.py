"""Read-only post-close check. No account access or publication of preview files."""
from collections import Counter
from concurrent.futures import ThreadPoolExecutor
from datetime import timedelta
import json
import math
import os
from pathlib import Path
import re
import subprocess
import sys
import time

import requests

from sources import ROOT, MIS, TWSE_WEB, _idx, load_json, now_tpe
from stock_trend_history import complete_snapshot, verified_index_values, parse_date

sys.path.insert(0, str(ROOT / 'personal'))
from export_rank_base import build


def node(program, *args, payload=None):
    return subprocess.run(
        ['node', '--input-type=module', '-e', program, *args], cwd=ROOT,
        input=json.dumps(payload, allow_nan=False), capture_output=True,
        text=True, check=True, timeout=30,
    ).stdout.strip()


def sessions(day):
    module = Path(os.environ.get('TAIL_CALENDAR', ROOT / 'personal/calendar.mjs'))
    days = [(day + timedelta(days=i)).isoformat() for i in range(-18, 19)]
    return json.loads(node("""
        const {isTradingDay} = await import(process.argv[1]);
        console.log(JSON.stringify(process.argv.slice(2).filter(isTradingDay)));
    """, module.resolve().as_uri(), *days))


def price(raw):
    try:
        x = float(raw)
        return x if math.isfinite(x) and x > 0 else None
    except (TypeError, ValueError):
        return None


def bar(p, v, h, low, stamp):
    p, v, h, low = map(price, (p, v, h, low))
    if p and v and h and low and low <= p <= h and v.is_integer():
        return dict(price=p, volume=int(v), high=h, low=low, stamp=stamp)


def read_batch(channels, day):
    try:
        resp = requests.get(MIS, params={'ex_ch': '|'.join(channels), 'json': '1',
                            'delay': '0', '_': int(time.time()*1000)},
                            headers={'Accept': 'application/json',
                                     'User-Agent': 'Mozilla/5.0 (GitHub Actions; Taiwan Market Monitor)'},
                            timeout=(4, 16))
        resp.raise_for_status()
        data = resp.json()
        if data.get('rtcode') not in (None, '0000') or not isinstance(data.get('msgArray'), list):
            return {}, 'invalid_response'
    except (requests.RequestException, ValueError, AttributeError) as exc:
        return {}, type(exc).__name__
    found = {}
    for row in data['msgArray']:
        if not isinstance(row, dict):
            continue
        channel = f"{row.get('ex')}_{row.get('c')}.tw"
        stamp = str(row.get('t', ''))
        if channel not in channels or re.sub('[-/]', '', str(row.get('d'))) != day.replace('-', ''):
            continue
        if not re.fullmatch(r'\d\d:[0-5]\d:[0-5]\d', stamp) or not '09:00:00' <= stamp <= now_tpe().strftime('%H:%M:%S'):
            continue
        if channel == 'tse_t00.tw':
            if '13:30:00' <= stamp <= '13:33:00' and price(row.get('z')):
                found['index'] = price(row['z'])
            continue
        if stamp > '13:30:00':
            continue
        q = bar(row.get('z'), (price(row.get('v')) or 0)*1000, row.get('h'), row.get('l'), stamp)
        if q:
            found[row['c']] = q
    return found, 'ok' if found else 'no_valid_trade'


def closing_index(day):
    # Never persist or interpolate a missing close. FMTQIK may publish later.
    try:
        response = requests.get(f'{TWSE_WEB}/rwd/zh/afterTrading/FMTQIK',
                                params={'date': day[:7].replace('-', '')+'01', 'response':'json'},
                                timeout=(4, 8))
        response.raise_for_status()
        data = response.json()
        if data.get('stat') != 'OK' or parse_date(data['date']) != day[:7]+'-01':
            return None
        date_col = _idx(data['fields'], '日期')
        value_col = _idx(data['fields'], '發行量加權股價指數')
        for row in data['data']:
            if parse_date(row[date_col]) == day:
                return price(str(row[value_col]).replace(',', ''))
    except (requests.RequestException, KeyError, ValueError, IndexError, TypeError, AttributeError):
        return None


def evidence(base):
    day, stocks = base['date'], base['stocks']
    ix = verified_index_values().get(day) or closing_index(day)
    official = load_json(ROOT / f'data/history/stock-trend-market/{day}.json', {})
    got, diagnostics = {}, Counter()
    if (official.get('source') == 'date-verified official TWSE + TPEx close'
            and official.get('quote_schema') == 2 and complete_snapshot(official, day)):
        for ticker, info in stocks.items():
            row = official['stocks'].get(ticker, {})
            market = {'twse': 'tse', 'tpex': 'otc'}.get(row.get('market'))
            if market and market == info.get('market'):
                q = bar(row.get('price'), row.get('volume'), row.get('high'), row.get('low'), 'official')
                if q:
                    got[ticker] = q
    print('CLOSE_ARCHIVE', len(got), 'index', bool(ix), flush=True)
    deadline = time.monotonic()+185
    with ThreadPoolExecutor(max_workers=4) as pool:
        for attempt in range(3):
            missing = [f"{s['market']}_{k}.tw" for k, s in stocks.items()
                       if k not in got and s.get('market') in ('tse','otc')]
            groups = [] if ix else [['tse_t00.tw']]
            groups.extend(missing[i:i+25] for i in range(0, len(missing), 25))
            if not groups or time.monotonic() >= deadline:
                break
            for result, status in pool.map(lambda group: read_batch(group, day), groups):
                diagnostics[status] += 1
                ix = result.pop('index', ix)
                got.update(result)
            print('MIS_PASS', attempt+1, len(got), 'index', bool(ix), dict(diagnostics), flush=True)
    return ix, got


RANK = """
import fs from 'node:fs';
import {rankCandidates} from './personal/intraday-rank.mjs';
const {base,index,bars}=JSON.parse(fs.readFileSync(0,'utf8'));
const stocks=new Map(Object.entries(bars));
for(const mode of ['margin','cash']){
    const pool=Object.keys(base.stocks).filter(k=>base.stocks[k][mode]);
    const count=pool.filter(k=>stocks.has(k)).length;
    const model=mode==='margin'?'VC-P2':'F-H2.5';
    console.log('CLOSE_COVERAGE',model,count+'/'+pool.length);
    if(!index||!pool.length||count<pool.length*.95){
        console.log('CLOSE_SKIP',model,!index?'missing closing TAIEX':'insufficient coverage');
        continue;
    }
    const {top}=rankCandidates(base,{index,stocks},mode);
    console.log('CLOSE_ESTIMATE_ONLY',model,JSON.stringify(top.map(r=>({
        ticker:r.ticker,name:r.name,score:+r.score.toFixed(4),...bars[r.ticker]
    }))));
}
"""


def main():
    now = now_tpe()
    day = now.date().isoformat()
    if now.strftime('%H:%M:%S') < '13:30:00':
        print('CLOSE_SKIP before close', day)
        return
    days = sessions(now.date())
    if day not in days or day in (days[0], days[-1]):
        print('CLOSE_SKIP holiday or calendar unavailable', day)
        return
    i = days.index(day)
    print('POST_CLOSE_CHECK_ONLY', day, 'Asia/Taipei', 'next', days[i+1],
          'MIS uses actual same-day last trades, not an intraday replay')
    base = build(days[i-1], day)
    index, bars = evidence(base)
    print('CLOSE_TAIEX', index, 'stock timestamps', Counter(
        'official' if q['stamp']=='official' else '13:30' if q['stamp']=='13:30:00'
        else 'earlier' for q in bars.values()))
    print(node(RANK, payload={'base':base, 'index':index, 'bars':bars}))


if __name__ == '__main__':
    try:
        main()
    except (ValueError, KeyError, OSError, subprocess.SubprocessError) as exc:
        print('CLOSE_SKIP inputs unavailable', type(exc).__name__)
