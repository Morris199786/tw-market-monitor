import json,pathlib,numpy as np,pandas as pd
P=pathlib.Path
def read(p):return json.loads(P(p).read_text())
idx=pd.Series(read('m7_historical_index.json'),dtype=float).sort_index()
sig=read('fz14_research_signals.json');dates=idx.index
pool=read('research/four_pool_d500.json')['years'];heat=set(read('research/short_heat_snapshot.json'))
universe=heat|set().union(*(set(v['market_caps']) for v in pool.values()))
records=[]
for d in dates:
 for m in ('twse','tpex'):
  for k,v in read('research_market_cache/'+d+'_'+m+'.json')['stocks'].items():
   if len(k)==4 and k.isdigit() and k[0]!='0':records.append((d,k,*[v.get(f) for f in ('close','open','volume','high','low')]))
df=pd.DataFrame(records,columns=['date','ticker','close','open','volume','high','low'])
assert not df.duplicated(['date','ticker']).any()
C,O,V,H,L=[df.pivot(index='date',columns='ticker',values=f).reindex(dates).apply(pd.to_numeric,errors='coerce').where(lambda x:x>0) for f in ['close','open','volume','high','low']]
del df,records
ev=pd.DataFrame(False,index=dates,columns=C.columns)
for row in read('evidence/event_evidence.json'):
 e=row['event'];d,k=e['date'],e['ticker']
 if d in ev.index and k in ev.columns:ev.loc[d,k]=True
daily=C.pct_change(fill_method=None).mask(ev);mkt=idx.pct_change(fill_method=None)
valid=C.rolling(21,min_periods=21).count().eq(21)&~ev.rolling(20,min_periods=1).max().astype(bool)
liq=(C*V).rolling(20,min_periods=20).mean().ge(50_000_000)
rel={n:C.pct_change(n,fill_method=None).sub(idx.pct_change(n,fill_method=None),axis=0) for n in [5,10,20]}
weak_days=daily.lt(0).where(daily.notna()).rolling(20,min_periods=20).mean()
eff=(C-C.shift(20))/C.diff().abs().rolling(20,min_periods=20).sum().replace(0,np.nan)
levels=pd.Series({d:v.get('level') if v.get('ready') else None for d,v in sig.items()}).reindex(dates)
red=levels.eq(3);qual=red.rolling(3,min_periods=3).sum().eq(3)
starts=np.flatnonzero((qual&~qual.shift(1,fill_value=False)).to_numpy())
# Fixed D5 close exit, next day begins new red count. No overlapping scheduled baskets.
rows=[];cycles=[]
rebound2=C.pct_change(2,fill_method=None).sub(idx.pct_change(2,fill_method=None),axis=0)
for poolname in ('D500_heat','all_market'):
 for reentry in ('A_once','B_reset3'):
  for model in ('10d','down_days','rebound_weak'):
   count=0;used=False;armed=False;next_count=0;rebound_count=0;episode=None
   for j in range(len(dates)-6):
    if not red.iloc[j]:
     count=0;used=False;armed=False;rebound_count=0;episode=None
     continue
    if j==0 or not red.iloc[j-1]:episode=dates[j]
    if j<next_count:continue
    if reentry=='A_once' and used:continue
    count+=1
    if count<3:continue
    if model=='rebound_weak':
     if not armed:
      armed=True;rebound_count=0;continue
     rebound_count=rebound_count+1 if mkt.iloc[j]>0 else 0
     if rebound_count<2:continue
    entry=dates[j+1];exit=dates[j+6];y=entry[:4]
    if y not in pool:continue
    eligible=valid.iloc[j]&liq.iloc[j]
    if poolname=='D500_heat':eligible=eligible&C.columns.isin(set(pool[y]['market_caps'])|heat)
    if model=='10d':score=rel[10].iloc[j]
    elif model=='down_days':score=-weak_days.iloc[j]
    else:score=rebound2.iloc[j]
    chosen=score.where(eligible).dropna().sort_index().sort_values(kind='stable').head(2)
    if chosen.empty:continue
    used=True;count=0;armed=False;rebound_count=0;next_count=j+7
    group=dict(pool=poolname,reentry=reentry,model=model,episode=episode,signal=dates[j],entry=entry,exit=exit,eligible=int(eligible.sum()))
    cycles.append(group)
    for rank,k in enumerate(chosen.index,1):
     op=O.iloc[j+1][k];prev=C.iloc[j][k];c=C.iloc[j+6][k]
     blocked=not np.isfinite(op) or (H.iloc[j+1][k]==L.iloc[j+1][k] and op/prev-1<=-.09)
     reason='blocked' if blocked else 'corporate_event' if ev.iloc[j+1:j+7][k].any() else 'missing' if not np.isfinite(c) else 'ok'
     # A theoretical fixed notional return, no borrowing availability; no refill for failed entry.
     net=100*(1-c/op-.003-.0008-.000399*(1+c/op)) if reason=='ok' else np.nan
     rows.append(dict(**group,rank=rank,ticker=k,reason=reason,net=net))
out=P('reset_research');out.mkdir(exist_ok=True)
f=pd.DataFrame(rows);a=pd.DataFrame(cycles)
f['year']=f.entry.str[:4].astype(int);f['split']=np.select([f.year<=2022,f.year<=2024],['train','validation'],default='holdout')
f.to_csv(out/'trades.csv',index=False);a.to_csv(out/'cycles.csv',index=False)
summary=[]
for key,g in f.groupby(['pool','reentry','model','split']):
 v=g.net.dropna()
 # Equal half-basket theoretical contribution; invalid observations separately disclosed, not investable NAV.
 basket=g.assign(net0=g.net.fillna(0)).groupby('entry').net0.sum()/2
 summary.append(dict(zip(['pool','reentry','model','split'],key),cycles=g.entry.nunique(),episodes=g.episode.nunique(),n=len(v),excluded=len(g)-len(v),win=100*(v>0).mean(),mean=v.mean(),median=v.median(),avg_win=v[v>0].mean(),avg_loss=v[v<0].mean(),basket_sum=basket.sum()))
s=pd.DataFrame(summary);s.to_csv(out/'summary.csv',index=False)
print('COVERAGE',len(dates),len(C.columns),flush=True)
print('TRAIN D5',s[s.split=='train'].round(3).to_string(index=False),flush=True)
