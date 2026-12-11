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

# Freeze original entry dates and market signals, including the carry-in at 2019.
base=pd.read_csv('original/trades.csv')
base=base[(base.pool=='D500_heat')&(base.reentry=='A_once')&(base.model=='10d')].copy()
events=base.drop_duplicates('entry')
# Same original research liquidity/event mask for all models. For 30-day rank history,
# each day uses its own annual pool, not the eventual signal-date constituents.
ret={n:C.pct_change(n,fill_method=None) for n in (5,10,20)}
bm={n:idx.pct_change(n,fill_method=None) for n in (5,10,20)}
mom=.25*ret[5]+.35*ret[10]+.40*ret[20]
vr=V.rolling(5,min_periods=4).mean()/V.rolling(20,min_periods=18).mean()
# Production J1 data rules, plus original short research exclusions.
quality=valid & ~C.pct_change(fill_method=None).abs().gt(.22).rolling(20,min_periods=20).max().fillna(1).astype(bool) & vr.notna()
membership=pd.DataFrame(False,index=dates,columns=C.columns)
for y,group in membership.groupby(membership.index.str[:4]):
 if y in pool:membership.loc[group.index,:]=C.columns.isin(set(pool[y]['market_caps'])|heat)
# Mirrors percentage distance symmetrically using low as denominator.
strong=quality & membership & C.div(C.rolling(21,min_periods=21).max()).ge(.875)
weak=quality & membership & C.div(C.rolling(21,min_periods=21).min()).le(1.125)
for n in (5,10,20):
 strong &= ret[n].gt(bm[n].clip(lower=0),axis=0)
 weak &= ret[n].lt(bm[n].clip(upper=0),axis=0)
def score(mask,reverse=False):
 return 100*(.85*( -mom if reverse else mom).where(mask).rank(axis=1,pct=True,method='average')+.15*vr.where(mask).rank(axis=1,pct=True,method='average'))
# S1 uses the actual production full-universe hold_score: no invented score
# for non-eligible long entries. S2/S3 use a mirror of the J1 eligible entry score.
fullscore=score(quality&membership)
shortscore=score(weak,True)
rank=shortscore.rank(axis=1,ascending=False,method='first')
topcount=rank.le(10).rolling(10,min_periods=10).sum()
d=C.diff()
up=V.where(d.gt(0),0).rolling(20,min_periods=20).sum()
down=V.where(d.lt(0),0).rolling(20,min_periods=20).sum()
down_ratio=down/(up+down).replace(0,np.nan)
clv=(H-C)/(H-L).replace(0,np.nan)
clv=clv.clip(0,1).rolling(3,min_periods=2).mean()
extra=~(down_ratio.lt(.60)&clv.lt(.60)) & topcount.ge(2) & V.rolling(20,min_periods=20).count().eq(20) & (H.notna()&L.notna()).rolling(3,min_periods=3).sum().eq(3)
rows=[];coverage=[]
for e in events.itertuples():
 j=dates.get_loc(e.signal);i=dates.get_loc(e.entry);end=dates.get_loc(e.exit)
 assert i==j+1 and end==j+6
 elig=valid.iloc[j]&liq.iloc[j]&C.columns.isin(set(pool[e.entry[:4]]['market_caps'])|heat)
 for model in ('S0','S1','S2','S3'):
  if model=='S0':
   scores=rel[10].iloc[j].where(elig);ascending=True
  elif model=='S1':
   scores=fullscore.iloc[j].where(elig);ascending=True
  else:
   scores=shortscore.iloc[j].where(elig & (extra.iloc[j] if model=='S3' else True));ascending=False
  chosen=scores.dropna().sort_index().sort_values(ascending=ascending,kind='stable').head(2)
  coverage.append(dict(model=model,entry=e.entry,signal=e.signal,candidates=int(scores.notna().sum()),selected=len(chosen)))
  for r,k in enumerate(chosen.index,1):
   op=O.iloc[i][k];prev=C.iloc[j][k];c=C.iloc[end][k]
   reason='blocked' if not np.isfinite(op) or (H.iloc[i][k]==L.iloc[i][k] and op/prev-1<=-.09) else 'corporate_event' if ev.iloc[i:end+1][k].any() else 'missing' if not np.isfinite(c) else 'ok'
   # Retain the pre-existing event exclusion for fair comparison; disclose look-ahead.
   net=np.nan;hit=None;fill=None;cover=None;blocked=[]
   if reason=='ok':
    pending=False
    for t in range(i,len(dates)):
     o,h,l,c=(v.iloc[t][k] for v in (O,H,L,C))
     if not all(np.isfinite([o,h,l,c])):
      if pending:blocked.append(dates[t]);continue
      reason='missing_path';break
     if pending:
      p=C.iloc[t-1][k]
      if h==l and np.isfinite(p) and o/p-1>=.09:blocked.append(dates[t]);continue
      fill=o;cover=dates[t];break
     if t<end and c>=op*1.08:
      hit=dates[t];pending=True;continue
     if t>=end:fill=c;cover=dates[t];break
    if fill is not None:net=100*(1-fill/op-.003-.0008-.000399*(1+fill/op))
    else:reason='unresolved' if reason=='ok' else reason
   rows.append(dict(model=model,entry=e.entry,signal=e.signal,exit=e.exit,rank=r,ticker=k,reason=reason,net=net,score=chosen[k],hit=hit,cover=cover,blocked=';'.join(blocked)))
a=pd.DataFrame(rows);cov=pd.DataFrame(coverage)
a['year']=a.entry.str[:4].astype(int)
a['split']=np.select([a.year<=2022,a.year<=2024],['train','validation'],default='holdout')
p=P('mirror_research');p.mkdir(exist_ok=True);a.to_csv(p/'trades.csv',index=False);cov.to_csv(p/'coverage.csv',index=False)
# Regression: reproduce baseline selected names and total corrected P&L.
b=a[a.model=='S0']
assert set(zip(b.entry,b.ticker))==set(zip(base.entry,base.ticker.astype(str).str.zfill(4)))
assert b.net.notna().sum()==72
assert abs(b.net.sum()*7500-292942.12)<.02
print('BASELINE_PASS',flush=True)
eventidx=events.entry
basket=a.groupby(['entry','model']).net.sum().unstack().reindex(eventidx).fillna(0)/2
for model,g in a.groupby('model'):
 print('MODEL',model,flush=True)
 for split,z in [('all',g),*list(g.groupby('split'))]:
  n=g if split=='all' else z
  dates0=eventidx if split=='all' else eventidx[(eventidx.str[:4].astype(int)<=2022) if split=='train' else ((eventidx.str[:4].astype(int)>=2023)&(eventidx.str[:4].astype(int)<=2024)) if split=='validation' else eventidx.str[:4].astype(int)>=2025]
  cc=cov[(cov.model==model)&cov.entry.isin(dates0)]
  v=z.net.dropna()
  print('SPLIT',split,'events',len(dates0),'active',int((cc.selected>0).sum()),'empty',int((cc.selected==0).sum()),'n',len(v),'excluded',int(z.net.isna().sum()),'win',round(100*(v>0).mean(),3),'mean',round(v.mean(),4),'median',round(v.median(),4),'worst',round(v.min(),4),'pnl25',round(v.sum()*7500,2),'avg_win',round(v[v>0].mean(),4),'avg_loss',round(v[v<0].mean(),4),flush=True)
 for y,z in g.groupby('year'):print('YEAR',int(y),'n',int(z.net.notna().sum()),'win',round(100*(z.net.dropna()>0).mean(),2),'pnl25',round(z.net.sum()*7500,2),flush=True)
 delta=basket[model]-basket.S0
 print('EVENT_DELTA',round(delta.mean(),4),'better',int((delta>0).sum()),'ties',int((delta==0).sum()),flush=True)
 print('LEAVE_YEAR_OUT',[(y,round(delta[~delta.index.str.startswith(y)].mean(),4)) for y in sorted(set(delta.index.str[:4]))],flush=True)
 rng=np.random.default_rng(20261211)
 print('BOOTSTRAP95',np.quantile(rng.choice(delta.to_numpy(),size=(10000,len(delta)),replace=True).mean(axis=1),[.025,.975]).round(4).tolist(),flush=True)
 print('EXCLUDED',g[g.net.isna()][['entry','ticker','reason']].to_string(index=False),flush=True)
