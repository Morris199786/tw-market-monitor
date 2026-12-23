"""Raw MIS rows live only in the current run. Never cache an attempted batch as complete."""
import math
import os
import time
from pathlib import Path

from sources import MIS, get_json, load_json, n, now_tpe, save_json


EXCHANGES = {'twse': ('tse',), 'tpex': ('otc',)}
INDICES = ('tse_t00.tw', 'otc_o00.tw')
BATCH_SIZE = 50
CACHE_SECONDS = 300
PASS_SECONDS = 95


def channel(row):
    ex = str(row.get('ex', '')).lower()
    code = str(row.get('c', '')).strip()
    return f'{ex}_{code}.tw' if ex in ('tse', 'otc') and code else ''


def dated(row, day):
    return str(row.get('d', '')).replace('-', '').replace('/', '') == day


def positive(value):
    number = n(value)
    return math.isfinite(number) and number > 0


def priced(row):
    if not positive(row.get('y')):
        return False
    if positive(row.get('z')):
        return True
    return channel(row) not in INDICES and any(
        positive(part) for key in ('b', 'a') for part in str(row.get(key, '')).split('_')
    )


def run_cache():
    raw = os.environ.get('MIS_RUN_CACHE')
    if not raw:
        return {}
    cache = load_json(Path(raw), {})
    if (cache.get('date') == now_tpe().strftime('%Y%m%d')
            and 0 <= time.time() - cache.get('timestamp', 0) <= CACHE_SECONDS):
        return cache
    return {}


def batches(missing, covered, attempt):
    # On retries, request the two benchmark channels separately so a failed
    # stock batch cannot repeatedly block publication. Leave successful rows out.
    indices = sorted(missing.intersection(INDICES))
    if attempt and indices:
        yield indices
        indices = []
    stocks = missing.difference(INDICES)
    first = sorted(ch for ch in stocks if ch[4:-3] not in covered)
    later = sorted(stocks.difference(first))
    # Rotate within each tier to avoid starving the same tail on timeouts.
    for group in (first, later):
        if group:
            start = (int(time.time() // 180) * 31 + attempt * 17) % len(group)
            group[:] = group[start:] + group[:start]
    ordered = indices + first + later
    size = BATCH_SIZE if not attempt else 40
    for start in range(0, len(ordered), size):
        yield ordered[start:start+size]


def fetch_rows(tickers, master, include_indices=False, covered=None):
    wanted = set(INDICES if include_indices else ())
    for t in tickers:
        market = master.get(t, {}).get('market')
        exchanges = EXCHANGES.get(market, ('tse', 'otc'))
        wanted.update(f'{ex}_{t}.tw' for ex in exchanges)

    day = now_tpe().strftime('%Y%m%d')
    cache = run_cache()
    rows = {ch: row for ch, row in cache.get('rows', {}).items()
            if channel(row) == ch and dated(row, day)}
    stale = set(cache.get('stale', []))
    if covered is None:
        covered = set(cache.get('covered', []))
    stamp = cache.get('timestamp', time.time())
    deadline = time.monotonic() + PASS_SECONDS
    # A fast sweep alone can starve slow responses. Give outstanding batches
    # a longer read timeout on the shared turnover pass, within the same budget.
    read_timeout = 18 if cache.get('with_indices') else 10
    # Finish a first pass over all exchanges before retrying. A second consumer
    # (turnover) can recover outstanding channels without refetching good ones.
    for attempt in range(3):
        missing = {ch for ch in wanted - stale if ch not in rows or not priced(rows[ch])}
        if not missing or time.monotonic() >= deadline:
            break
        if attempt:
            time.sleep(attempt)
        for batch in batches(missing, covered, attempt):
            if time.monotonic() >= deadline:
                break
            try:
                params = {'ex_ch': '|'.join(batch), 'json': '1', 'delay': '0',
                          '_': str(int(time.time() * 1000))}
                started = time.monotonic()
                data = get_json(MIS, params=params, timeout=(4, read_timeout), tries=1)
                arr = data.get('msgArray')
                if not isinstance(arr, list) or not arr or data.get('rtcode') not in (None, '0000'):
                    raise ValueError('missing MIS data')
            except (RuntimeError, OSError, ValueError, AttributeError) as exc:
                reason = 'timeout' if 'timed out' in str(exc).lower() else type(exc).__name__
                print('MIS request failed', 'pass', attempt + 1, 'size', len(batch), reason)
            else:
                outdated, received = set(), set()
                for row in arr:
                    if not isinstance(row, dict):
                        continue
                    ch = channel(row)
                    if ch not in batch:
                        continue
                    if not dated(row, day):
                        outdated.add(ch)
                        continue
                    received.add(ch)
                    if ch not in rows or not priced(rows[ch]):
                        rows[ch] = row
                # Stale individual securities in an otherwise current response
                # (e.g. suspended trading) are not gaps in the network response.
                print('MIS batch', len(batch), 'received', len(received),
                      'elapsed', round(time.monotonic() - started, 2))
                if received:
                    stale.update(outdated - received)
            time.sleep(.25)
    raw = os.environ.get('MIS_RUN_CACHE')
    if raw:
        save_json(Path(raw), {'date': day, 'timestamp': stamp, 'rows': rows,
                             'stale': sorted(stale), 'covered': sorted(covered),
                             'with_indices': include_indices or cache.get('with_indices', False)})
    result = [rows[ch] for ch in sorted(wanted) if ch in rows]
    print('MIS coverage', sum(priced(r) for r in result), '/', len(wanted))
    return result
