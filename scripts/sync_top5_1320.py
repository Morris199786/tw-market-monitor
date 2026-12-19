"""Mirror the two public 13:20 snapshots. Never calculate or deliver rankings here."""
import argparse
import json
import math
import re
import time
from datetime import date, datetime
from http.client import HTTPException
from pathlib import Path
from tempfile import TemporaryDirectory
from urllib.error import HTTPError
from urllib.request import Request, urlopen
from zoneinfo import ZoneInfo

TAIPEI = ZoneInfo('Asia/Taipei')
DATA = Path(__file__).resolve().parents[1] / 'data'
CLIENT = 'tw-market-monitor/1.0 (+https://github.com/Morris199786/tw-market-monitor)'
API = 'https://m7-personal.morris860910.workers.dev/api/'
HISTORY = 'history/top5-1320'
FILES = {'cash': 'cash_top5_1320.json', 'margin': 'vcp2_top5_1320.json'}
ROOT_KEYS = set('as_of_date updated_at model price_mode status next_trading_day covered universe top5'.split())
ROW_KEYS = set('rank ticker name score close price limit_up limit_up_price quote_time'.split())
MODELS = {'cash': 'F-H2.5', 'margin': 'VC-P2'}


def checked_day(value):
    if not isinstance(value, str) or date.fromisoformat(value).isoformat() != value:
        raise ValueError('Invalid session')
    return value


def fetch(path):
    request = Request(API + path, headers={'User-Agent': CLIENT, 'Accept': 'application/json',
                                            'Cache-Control': 'no-cache'})
    with urlopen(request, timeout=7) as response:
        if response.url != request.full_url or response.headers.get_content_type() != 'application/json':
            raise ValueError('Unexpected response')
        data = response.read(16385)
        if len(data) > 16384:
            raise ValueError('Response exceeds maximum size')
        return json.loads(data)


def number(x):
    return type(x) in (float, int) and math.isfinite(x)


def read(path):
    return json.loads(path.read_text(encoding='utf-8')) if path.exists() else None


def write(path, snapshot):
    path.parent.mkdir(parents=True, exist_ok=True)
    with TemporaryDirectory(dir=path.parent) as tmp:
        staged = Path(tmp) / path.name
        staged.write_text(json.dumps(snapshot, ensure_ascii=False, allow_nan=False, indent=2) + '\n',
                          encoding='utf-8')
        staged.replace(path)


def require(condition):
    if not condition:
        raise ValueError('Invalid public ranking data')


def session_time(value, day):
    require(isinstance(value, str) and value.startswith(day + 'T') and value.endswith('+08:00'))
    require(datetime.fromisoformat(value).isoformat(timespec='seconds') == value)
    return value[11:19]


def validate(snap, mode, today, requested=None):
    require(isinstance(snap, dict) and snap.keys() == ROOT_KEYS)
    require(snap['model'] == MODELS[mode] and snap['price_mode'] == 'intraday_preview')
    rows, status = snap['top5'], snap['status']
    require(isinstance(rows, list) and len(rows) <= 5)
    if status == 'pending':
        require(not rows and not requested)
        return
    day = checked_day(snap['as_of_date'])
    require(day <= today and (not requested or day == requested))
    require(snap['next_trading_day'] is None or checked_day(snap['next_trading_day']) > day)
    updated = session_time(snap['updated_at'], day) if snap['updated_at'] is not None else ''
    covered, universe = snap['covered'], snap['universe']
    if status == 'unavailable':
        require(not rows and covered is None and universe is None)
        return
    require(status == 'ok' and '13:19:00' <= updated < '13:22:00')
    require(type(covered) is type(universe) is int and universe > 0)
    require(len(rows) <= covered <= universe and covered >= .95 * universe)
    seen = set()
    for rank, row in enumerate(rows, 1):
        require(isinstance(row, dict) and row.keys() == ROW_KEYS)
        require(type(row['rank']) is int and row['rank'] == rank)
        ticker, name = row['ticker'], row['name']
        require(isinstance(ticker, str) and re.fullmatch(r'[1-9][0-9]{3,5}', ticker) and ticker not in seen)
        seen.add(ticker)
        require(isinstance(name, str) and name.strip() and len(name) <= 80 and name.isprintable())
        require(number(row['score']) and 0 <= row['score'] <= 100)
        require('13:00:00' <= session_time(row['quote_time'], day) <= updated)
        price, upper = row['price'], row['limit_up_price']
        require(number(price) and number(row['close']) and price == row['close'] > 0)
        if upper is None:
            require(row['limit_up'] is None)
        else:
            require(number(upper) and price <= upper and row['limit_up'] is (price == upper))


def publish(data, mode, snap):
    day = snap['as_of_date']
    latest = data / FILES[mode]
    archive = data / HISTORY / day / FILES[mode]
    previous, saved = read(latest), read(archive)
    last_day = (previous or {}).get('as_of_date') or ''
    # Keep the first successful capture, including when repairing a missing file.
    for old in (saved, previous):
        if old and old['as_of_date'] == day and old['status'] == 'ok':
            validate(old, mode, day, day)
            snap = old
            break
    if saved != snap:
        write(archive, snap)
    if last_day <= day and previous != snap:
        write(latest, snap)


def sync(day=None, *, data=DATA, loader=fetch, clock=lambda: datetime.now(TAIPEI), pause=time.sleep):
    prefix = f'{HISTORY}/{checked_day(day)}/' if day else ''
    pending = set(FILES)
    errors = {}
    for attempt in range(13):
        now = clock()
        today = now.date().isoformat()
        for mode in sorted(pending):
            try:
                snap = loader(prefix + FILES[mode])
                validate(snap, mode, today, day)
                errors.pop(mode, None)
                if snap['status'] == 'pending':
                    continue
                publish(data, mode, snap)
                if day or (snap['as_of_date'] == today and snap['status'] == 'ok'):
                    pending.remove(mode)
            except HTTPError as exc:
                errors[mode] = f'HTTP {exc.code}'
                exc.close()
            except (ValueError, OSError, HTTPException, OverflowError, RecursionError) as exc:
                errors[mode] = type(exc).__name__
        if day or not pending or attempt == 12 or clock().strftime('%H:%M') not in ('13:20', '13:21'):
            break
        pause(5)
    for mode in sorted(pending):
        print(f"::warning::{mode} 13:20 snapshot not ready ({errors.get(mode, 'no current ranking')})")
    return int(len(errors) == len(FILES))


if __name__ == '__main__':
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--date', type=checked_day, help='Retrieve archived snapshots for YYYY-MM-DD')
    raise SystemExit(sync(parser.parse_args().date))
