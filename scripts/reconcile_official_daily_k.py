"""Reconcile existing daily K universe with verified canonical OHLCV.
Do not synthesize candles or splice inconsistent price bases.
"""
from collections import Counter, defaultdict
from datetime import datetime
import argparse
import json
import math
from sources import ROOT, load_json, save_json
from stock_trend_history import completed_sessions, ensure_close_history
from update_daily_k import DEST, TZ, valid_bar, save_candles

PRICE_FIELDS=('open','high','low','close')

def same_price(a,b):
    return all(math.isclose(a[k],b[k],rel_tol=1e-8,abs_tol=.0001) for k in PRICE_FIELDS)

def reconcile(count=30, apply=False):
    now=datetime.now(TZ)
    dates=completed_sessions(count,now)
    rows=ensure_close_history(dates=dates)
    master=load_json(ROOT/'data/master.json',{})['stocks']
    sectors=load_json(ROOT/'data/sectors.json',{}).get('sectors',[])
    tracked={str(s['ticker']) for sec in sectors for s in sec.get('stocks',[])}
    existing={p.stem:p for p in DEST.glob('*.json') if p.stem in master}
    keys=(set(existing)|tracked)&set(master)
    by_ticker=defaultdict(dict)
    unavailable=Counter()
    for row in rows:
        assert row['quote_schema']==2
        day=row['date']
        for t in keys:
            q=row['stocks'].get(t)
            if not q or q['market']!=master[t].get('market'): continue
            b={'time':day,'open':q['open'],'high':q['high'],'low':q['low'],'close':q['price'],'volume':q['volume'],'source':'TWSE' if q['market']=='twse' else 'TPEx'}
            if valid_bar(b): by_ticker[t][day]=b
            else: unavailable['no_valid_ohlcv']+=1
    stats=Counter(); quarantined={}; changed=[]
    for t,official in sorted(by_ticker.items()):
        obj=load_json(DEST/(t+'.json'),{})
        old={b['time']:b for b in obj.get('bars',[]) if b.get('time') and valid_bar(b)}
        conflicts=[d for d,b in official.items() if d in old and not same_price(old[d],b)]
        # An isolated unverified high/low discrepancy with identical open/close
        # and at least 10 other matching sessions is not a price-basis shift.
        isolated_extreme = (len(conflicts)==1 and
            sum(d in old and same_price(old[d],b) for d,b in official.items())>=10 and
            old[conflicts[0]].get('source') not in ('TWSE','TPEx') and
            all(math.isclose(old[conflicts[0]][k],official[conflicts[0]][k],rel_tol=1e-8,abs_tol=.0001) for k in ('open','close')) and
            official[conflicts[0]]['high']>=old[conflicts[0]]['high'] and
            official[conflicts[0]]['low']<=old[conflicts[0]]['low'])
        if conflicts and not isolated_extreme:
            quarantined[t]={'dates':conflicts,'reason':'OHLC price basis mismatch; preserve entire history'}
            stats['quarantined_stocks']+=1
            stats['quarantined_price_rows']+=len(conflicts)
            continue
        merged=dict(old)
        for d,b in official.items():
            prev=old.get(d)
            if prev is None: stats['missing_repaired']+=1
            elif not same_price(prev,b): stats['isolated_extreme_repaired']+=1
            elif prev['volume']!=b['volume']: stats['volume_repaired']+=1
            elif prev.get('source') not in ('TWSE','TPEx'): stats['source_verified']+=1
            else: continue
            merged[d]=b
        assert all(d in merged and same_price(merged[d],b) and merged[d]['volume']==b['volume'] for d,b in official.items())
        if merged!=old:
            changed.append(t)
            if apply:
                if not merged: raise RuntimeError('empty repair')
                save_candles(t,master[t],now,[merged[d] for d in sorted(merged)],
                    [d for d in obj.get('missing_dates',[]) if d not in merged],
                    [d for d in obj.get('invalid_dates',[]) if d not in merged])
    report={'date':dates[-1],'from':dates[0],'sessions':len(dates),'applied':apply,
        'stats':dict(stats),'unavailable':dict(unavailable),'changed_stocks':len(changed),
        'quarantined':quarantined}
    print('DAILY_K_RECONCILE',json.dumps(report,ensure_ascii=False))
    if apply: save_json(ROOT/'data/daily_k_reconcile_diagnostics.json',report)
    return report

if __name__=='__main__':
    p=argparse.ArgumentParser()
    p.add_argument('--sessions',type=int,default=30)
    p.add_argument('--apply',action='store_true')
    a=p.parse_args()
    reconcile(a.sessions,a.apply)
