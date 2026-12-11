import json,pathlib, numpy as np,pandas as pd
P=pathlib.Path
def read(p):return json.loads(P(p).read_text())
idx=pd.Series(read('m7_historical_index.json'),dtype=float).sort_index()
sig=read('fz14_research_signals.json')
dates=idx.index
pool=read('research/four_pool_d500.json')['years']
heat=set(read('research/short_heat_snapshot.json'))
universe=heat|set().union(*(set(v['market_caps']) for v in pool.values()))
records=[]
for d in dates:
 for m in ('twse','tpex'):
  j=read('research_market_cache/'+d+'_'+m+'.json')
  for k,v in j['stocks'].items():
   if k in universe:records.append((d,k,*[v.get(f) for f in ('close','open','volume','high','low')]))
df=pd.DataFrame(records,columns=['date','ticker','close','open','volume','high','low'])
assert not df.duplicated(['date','ticker']).any()
C,O,V,H,L=[df.pivot(index='date',columns='ticker',values=f).reindex(dates).apply(pd.to_numeric,errors='coerce').where(lambda x:x>0) for f in ['close','open','volume','high','low']]
del df,records
# No future corporate event information in selection. Mask event-day returns and
# censor forward windows crossing corporate actions rather than treat dividends as short profit.
ev=pd.DataFrame(False,index=dates,columns=C.columns)
for row in read('evidence/event_evidence.json'):
 e=row['event'];d,k=e['date'],e['ticker']
 if d in ev.index and k in ev.columns:ev.loc[d,k]=True
daily=C.pct_change(fill_method=None).mask(ev)
valid=C.rolling(21,min_periods=21).count().eq(21)&~ev.rolling(20,min_periods=1).max().astype(bool)
liq=(C*V).rolling(20,min_periods=20).mean().ge(50_000_000)
market=idx.pct_change(fill_method=None)
r={n:C.pct_change(n,fill_method=None).sub(idx.pct_change(n,fill_method=None),axis=0) for n in (5,10,20)}
up=market.gt(0)
reb=daily.sub(market,axis=0).where(up,axis=0).rolling(20,min_periods=3).mean()
levels=pd.Series({d:(v.get('level') if v.get('ready') else None) for d,v in sig.items()}).reindex(dates)
assert levels.loc['2019-01-02':'2026-12-01'].notna().mean()>.95,'FZ14 coverage'
red=levels.eq(3).astype(float).where(levels.notna())
triggers={f'S{i}':red.rolling(n,min_periods=n).sum().ge(k) for i,(n,k) in enumerate([(2,2),(3,3),(5,5),(5,3),(10,5),(10,7)],1)}
horizons=(0,1,3,5,10,15,20)
rows=[];bench=[];audit=[]
for label,t in triggers.items():
 # One signal per uninterrupted qualified episode. Also record all eligible days.
 starts=t&~t.shift(1,fill_value=False)
 for i in np.flatnonzero(starts.to_numpy()):
  if i+1>=len(dates):continue
  d,entry=dates[i],dates[i+1];y=entry[:4]
  if y not in pool:continue
  eligible=valid.iloc[i]&liq.iloc[i]&C.columns.isin(set(pool[y]['market_caps'])|heat)
  scores={f'{n}d':r[n].iloc[i].where(eligible) for n in (5,10,20)}
  scores['equal'] = sum(s.rank(pct=True) for s in scores.values())/3
  scores['rebound']=reb.iloc[i].where(eligible)
  audit.append(dict(trigger=label,signal=d,entry=entry,eligible=int(eligible.sum())))
  for h in horizons:
   j=i+1+h
   if j>=len(dates) or dates[j][:4]!=y:continue
   # Index close-to-close proxy, not open execution.
   bench.append(dict(trigger=label,entry=entry,h=h,ret=100*(1-idx.iloc[j]/idx.iloc[i])))
  for model,s in scores.items():
   for k in s.dropna().sort_index().sort_values(kind='stable').head(5).index:
    op=O.iloc[i+1][k]
    prev=C.iloc[i][k]
    blocked=not np.isfinite(op) or (H.iloc[i+1][k]==L.iloc[i+1][k] and op/prev-1<=-.09)
    for h in horizons:
     j=i+1+h
     if j>=len(dates) or dates[j][:4]!=y:continue
     close=C.iloc[j][k]
     reason='entry_missing_or_locked' if blocked else 'corporate_event' if ev.iloc[i+1:j+1][k].any() else 'exit_missing' if not np.isfinite(close) else 'ok'
     ret=100*(1-close/op) if reason=='ok' else np.nan
     # Illustrative roundtrip commission 2.8 discount and sale tax; borrow cost excluded.
     net=ret-100*(.003+.0008+.000399*(1+close/op)) if reason=='ok' else np.nan
     rows.append(dict(trigger=label,model=model,signal=d,entry=entry,ticker=k,h=h,reason=reason,ret=ret,net=net))
def summarize(rows,keys):
 f=pd.DataFrame(rows);f['year']=f.entry.str[:4].astype(int)
 f['split']=np.select([f.year<=2022,f.year<=2024],['train','validation'],default='holdout')
 out=[]
 for group,g in f.groupby(keys+['split','h']):
  a=g.ret.dropna()
  out.append(dict(zip(keys+['split','h'],group),n=len(a),events=g.entry.nunique(),total=len(g),win=round(100*(a>0).mean(),3),mean=round(a.mean(),3),median=round(a.median(),3),**({'net_win':round(100*(g.net.dropna()>0).mean(),3),'net_mean':round(g.net.mean(),3),'net_median':round(g.net.median(),3)} if 'net' in g else {})))
 return pd.DataFrame(out)
out=P('short_research');out.mkdir(exist_ok=True)
pd.DataFrame(rows).to_csv(out/'stock_events.csv',index=False)
pd.DataFrame(audit).to_csv(out/'trigger_events.csv',index=False)
b=summarize(bench,['trigger']);s=summarize(rows,['trigger','model'])
b.to_csv(out/'market_summary.csv',index=False);s.to_csv(out/'stock_summary.csv',index=False)
print('COVERAGE',len(dates),len(C.columns),'FZ14',levels.notna().sum(), 'events',len(audit),flush=True)
print('MARKET TRAIN',b[b.split=='train'].to_string(index=False),flush=True)
print('STOCK TRAIN D5 D10',s[(s.split=='train')&s.h.isin([5,10])].to_string(index=False),flush=True)
print('HOLDOUT NOT USED FOR MODEL CHOICE',flush=True)
