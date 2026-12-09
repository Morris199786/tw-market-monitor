"""Shared raw MIS evidence for a single invocation, never persisted to production."""
import os
import time
from pathlib import Path
from sources import MIS, get_json, now_tpe, load_json, save_json

def channel(row):
    ex=str(row.get('ex','')).lower()
    code=str(row.get('c','')).strip()
    return f'{ex}_{code}.tw' if ex in ('tse','otc') and code else ''

def fetch_rows(tickers, master, include_indices=False):
    wanted=set()
    for t in tickers:
        market=master.get(t,{}).get('market')
        for ex in (('tse',) if market=='twse' else ('otc',) if market=='tpex' else ('tse','otc')):
            wanted.add(f'{ex}_{t}.tw')
    if include_indices: wanted.update(('tse_t00.tw','otc_o00.tw'))
    day=now_tpe().strftime('%Y%m%d')
    raw=os.environ.get('MIS_RUN_CACHE')
    path=Path(raw) if raw else None
    old=load_json(path,{}) if path else {}
    if old.get('date')!=day or not 0<=time.time()-old.get('timestamp',0)<=300: old={}
    rows=old.get('rows',{})
    attempted=set(old.get('attempted',[]))
    missing=sorted(wanted-attempted)
    stamp=old.get('timestamp',time.time())
    for i in range(0,len(missing),120):
        batch=missing[i:i+120]
        for delay in (0,2,5):
            if delay: time.sleep(delay)
            try:
                data=get_json(MIS,params={'ex_ch':'|'.join(batch),'json':'1','delay':'0'},timeout=25,tries=1)
                arr=data.get('msgArray')
                if not isinstance(arr,list) or not arr: raise RuntimeError('empty MIS response')
                for r in arr:
                    ch=channel(r)
                    if ch in batch and str(r.get('d','')).replace('-','').replace('/','')==day:
                        rows[ch]=r
                attempted.update(batch)
                break
            except Exception as e: print('MIS batch retry',repr(e))
        time.sleep(.2)
    if path: save_json(path,{'date':day,'timestamp':stamp,'rows':rows,'attempted':sorted(attempted)})
    return [rows[ch] for ch in sorted(wanted) if ch in rows]
