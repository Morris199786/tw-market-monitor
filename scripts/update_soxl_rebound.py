#!/usr/bin/env python3
"""Frozen dual confirmation model D. Website only; no notifications."""
import json
import math
import os
from pathlib import Path
from datetime import datetime,timedelta,timezone
from zoneinfo import ZoneInfo
import pandas as pd
import pandas_market_calendars as mcal
import yfinance as yf

ROOT=Path(__file__).resolve().parents[1]
DEST=ROOT/'data/history/soxl-volume.json'
OUT=ROOT/'data/soxl_rebound.json'
START='2010-03-11'
NY=ZoneInfo('America/New_York')
def read(p): return json.loads(p.read_text())
def write(p,obj):
    p.parent.mkdir(parents=True,exist_ok=True)
    payload=json.dumps(obj,ensure_ascii=False,allow_nan=False,separators=(',',':'))+'\n'
    if p.exists() and p.read_text()==payload:return
    tmp=p.with_suffix('.tmp');tmp.write_text(payload);os.replace(tmp,p)
def numeric(v):return isinstance(v,(int,float)) and not isinstance(v,bool) and math.isfinite(v)
def sessions(now):
    today=now.astimezone(NY).date()
    sched=mcal.get_calendar('NYSE').schedule(start_date=START,end_date=today+timedelta(days=8))
    ready=[str(d.date()) for d,r in sched.iterrows() if now>=max(r.market_close.to_pydatetime(),r.market_close.to_pydatetime().astimezone(NY).replace(hour=17,minute=30,second=0,microsecond=0))]
    return ready,[str(d.date()) for d in sched.index]
def fetch(start,end):
    d=yf.Ticker('SOXL').history(start=start,end=end,auto_adjust=False,actions=True,raise_errors=True)
    if d.empty or d.index.has_duplicates:raise ValueError('SOXL empty or duplicated')
    rows={}
    for dt,row in d.iterrows():
        v=float(row.Volume); split=float(row.get('Stock Splits',0))
        if not math.isfinite(v) or v<=0 or v!=int(v) or not math.isfinite(split) or split<0:raise ValueError('Invalid volume or split')
        rows[str(dt.date())]=[int(v),split]
    return rows
def refresh_volume(ready):
    old=read(DEST) if DEST.exists() else {}
    prior=old.get('rows',{})
    if prior and (old.get('schema')!=1 or min(prior)!=START or any(not isinstance(v,list) or len(v)!=2 or not numeric(v[0]) or v[0]<=0 or not numeric(v[1]) for v in prior.values())):raise ValueError('Bad SOXL archive')
    missing=[d for d in ready if d not in prior]
    start=min(missing+[ready[max(0,len(ready)-10)]]) if prior else START
    end=(pd.Timestamp(ready[-1])+pd.Timedelta(days=1)).date().isoformat()
    new=fetch(start,end)
    if ready[-1] not in new:raise ValueError('Latest completed SOXL session not supplied')
    # Vendor volumes are split adjusted. A new split requires a full rebase.
    if prior and any(v[1] and prior.get(d,[0,0])[1]!=v[1] for d,v in new.items()):
        new=fetch(START,end);prior={}
    merged={**prior,**{d:v for d,v in new.items() if d in ready}}
    if sorted(merged)!=ready:raise ValueError('SOXL calendar mismatch: '+str(sorted(set(ready)-set(merged))[:15]))
    return {'schema':1,'source':'Yahoo Finance vendor split-adjusted volume','rows':merged}
def model(ready,all_sessions,archive,vix,sox):
    # No interpolation, no incomplete week, no lookahead.
    if not ready or any(d not in vix or not numeric(vix[d]) or vix[d]<=0 for d in ready if d>='2011-03-01'):
        raise ValueError('VIX archive missing eligible sessions')
    if any(d not in sox or not numeric(sox[d].get('close')) for d in ready):raise ValueError('SOX archive missing sessions')
    # The existing VIX archive starts in 2011. Model A can first confirm in
    # 2011; the original research used 2010 VIX as well. No fabricated values.
    idx=pd.DatetimeIndex(ready)
    v=pd.Series([archive['rows'][d][0] for d in ready],index=idx)
    weeks=v.resample('W-FRI').sum()
    last=v.index.to_series().resample('W-FRI').max()
    if any(pd.Timestamp(d)>idx[-1] and pd.Timestamp(d)<=weeks.index[-1] for d in all_sessions):weeks=weeks.iloc[:-1];last=last.iloc[:-1]
    def zscore(vol,n):
        r=vol.rolling(n,min_periods=n);return (vol-r.mean())/r.std(ddof=0).replace(0,float('nan'))
    z26=zscore(weeks.iloc[1:],26);z200=zscore(weeks,200)
    pos={d:i for i,d in enumerate(ready)}
    weekly=[]
    for date,day in last.items():
        a=z26.get(date,float('nan'));b=z200.get(date,float('nan'))
        weekly.append({'date':str(day.date()),'volume':int(weeks[date]),'z26':float(a) if math.isfinite(a) else None,'z200':float(b) if math.isfinite(b) else None})
    def episodes(key,threshold,lag):
        ss=[pos[r['date']] for r in weekly if r[key] is not None and r[key]>=threshold]
        ee=[i for k,i in enumerate(ss) if k==0 or i-ss[k-1]>60]
        result=[]
        for i in ee:
            t=next((t for t in range(i,min(i+21,len(ready))) if t>=lag and numeric(vix.get(ready[t])) and numeric(vix.get(ready[t-lag])) and vix[ready[t]]<vix[ready[t-lag]]),None)
            result.append((i,t))
        return result
    ae=episodes('z26',3,5);be=episodes('z200',4,10)
    aa={t for i,t in ae if t is not None};bb={t for i,t in be if t is not None}
    shared=next(pos[r['date']] for r in weekly if r['z200'] is not None)
    raw=[t for t in sorted(aa|bb) if t>=shared and ((t in aa and any(t-20<=u<=t for u in bb)) or (t in bb and any(t-20<=u<=t for u in aa)))]
    confirmed=[]
    for t in raw:
        if not confirmed or t-confirmed[-1]>60:confirmed.append(t)
    def w_at(t):return next((r for r in reversed(weekly) if r['date']<=ready[t]),{})
    def make(t,kind):
        date=ready[t];w=w_at(t)
        row={'date':date,'kind':kind,'close':sox[date]['close'],'vix':vix.get(date),'z26':w.get('z26'),'z200':w.get('z200')}
        if kind=='confirmed':
            e=t+1;row['entry']=ready[e] if e<len(ready) else None
            for h in (5,10,20):
                if e+h<=len(ready) and numeric(sox[ready[e]].get('open')) and sox[ready[e]]['open']>0:
                    entry=sox[ready[e]]['open'];row['ret'+str(h)]=(sox[ready[e+h-1]]['close']/entry-1)*100
                    lows=[sox[d].get('low') for d in ready[e:e+h]]
                    row['mae'+str(h)]=min(0,(min(lows)/entry-1)*100) if all(numeric(x) for x in lows) else None
                else:row['ret'+str(h)]=None;row['mae'+str(h)]=None
        return row
    events=[make(t,'confirmed') for t in confirmed]
    for i in sorted({i for i,t in ae+be}):
        if i>=shared:events.append(make(i,'warning'))
    # Deduplicate same day/type while retaining both model confirmations.
    events=sorted({(r['date'],r['kind']):r for r in events}.values(),key=lambda r:(r['date'],r['kind']))
    k=len(ready)-1
    def active(ep):
        for i,t in reversed(ep):
            if (t is not None and k-t<20) or (t is None and k-i<20):
                return {'burst':ready[i],'confirmation':ready[t] if t is not None else None,'burst_index':i,'confirmation_index':t}
        return None
    a=active(ae);b=active(be)
    cooldown=bool(confirmed and k-confirmed[-1]<=60)
    state='confirmed' if cooldown else 'waiting' if a or b else 'none'
    stats={}
    for h in (5,10,20):
        valid=[r for r in events if r['kind']=='confirmed' and numeric(r.get('ret'+str(h)))]
        ret=[r['ret'+str(h)] for r in valid];mae=[r['mae'+str(h)] for r in valid if numeric(r.get('mae'+str(h)))]
        stats[str(h)]={'n':len(ret),'mean':sum(ret)/len(ret) if ret else None,'win':sum(x>0 for x in ret)/len(ret)*100 if ret else None,'mae':sum(mae)/len(mae) if mae else None,'worst':min(mae) if mae else None}
    checks=sum(1+int(x['confirmation'] is not None) for x in (a,b) if x)
    targets=[]
    for label,x,lag,other in [('26週',a,5,b),('200週',b,10,a)]:
        if x and x['confirmation'] is None and k-x['burst_index']<20 and k+1>=lag and not cooldown:
            target=vix.get(ready[k+1-lag])
            if numeric(target):targets.append({'model':label,'value':target,'other_expires_in':20-(k-other['confirmation_index']) if other and other['confirmation_index'] is not None else None})
    return {'schema':1,'model':'D-v1','as_of':ready[-1],'state':state,'checks':checks,'a':a,'b':b,'cooldown':cooldown,'last_confirmed':ready[confirmed[-1]] if confirmed else None,'targets':targets,'latest_week':weekly[-1],'weekly':weekly,'events':events,'stats':stats,'vix':vix.get(ready[-1]),'vix_source':'existing us_sentiment_history.json','sox_source':'existing sox-history.json'}
def main():
    ready,all_sessions=sessions(datetime.now(timezone.utc))
    a=refresh_volume(ready)
    vix=read(ROOT/'data/us_sentiment_history.json')['series']['vix']
    sox={r['date']:r for r in read(ROOT/'data/history/sox-history.json')['rows']}
    result=model(ready,all_sessions,a,vix,sox)
    write(DEST,a);write(OUT,result)
    print('SOXL_REBOUND',result['as_of'],result['state'],result['latest_week'],result['stats'])
if __name__=='__main__':main()
