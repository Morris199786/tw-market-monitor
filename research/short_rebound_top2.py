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
   if k in universe:records.append((d,k,*[v.get(f) for f in ('close','open','volume','high','low')]))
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
rows=[];audit=[]
for i in starts:
 if i+1>=len(dates):continue
 # First qualifying rebound strictly after third red, only within same red episode.
 stop=i+1
 while stop<len(dates) and red.iloc[stop]:stop+=1
 signals={'T0':i}
 for label,condition in [('T1',lambda j:mkt.iloc[j]>0),('T2',lambda j:mkt.iloc[j]>=.01),('T3',lambda j:mkt.iloc[j]>0 and mkt.iloc[j-1]>0 and j>=i+2)]:
  j=next((j for j in range(i+1,stop) if condition(j)),None)
  if j is not None:signals[label]=j
 for timing,j in signals.items():
  if j+1>=len(dates):continue
  entry=dates[j+1];y=entry[:4]
  if y not in pool or dates[i][:4]!=y:continue
  eligible=valid.iloc[j]&liq.iloc[j]&C.columns.isin(set(pool[y]['market_caps'])|heat)
  ranks={n:rel[n].iloc[j].where(eligible) for n in (5,10,20)}
  models={'5d':ranks[5],'10d':ranks[10],'20d':ranks[20],'equal':sum(s.rank(pct=True) for s in ranks.values())/3,'down_days':-weak_days.iloc[j].where(eligible),'efficiency':eff.iloc[j].where(eligible)}
  # Rebound weakness measured strictly at signal close. T3 uses both rebound days.
  if timing!='T0':
   n=2 if timing=='T3' else 1
   rebound=C.pct_change(n,fill_method=None).iloc[j]-idx.pct_change(n,fill_method=None).iloc[j]
   models['rebound_weak']=rebound.where(eligible)
   models['rebound_plus_10d']=(rebound.where(eligible).rank(pct=True)+ranks[10].rank(pct=True))/2
   models['rebound_negative']=rebound.where(eligible & ranks[10].lt(0) & (C.pct_change(n,fill_method=None).iloc[j]<=0))
  audit.append(dict(episode=dates[i],signal=dates[j],entry=entry,timing=timing,wait=j-i,market_rebound=100*mkt.iloc[j]))
  for model,s in models.items():
   chosen=s.dropna().sort_index().sort_values(kind='stable').head(5)
   for rank,k in enumerate(chosen.index,1):
    op=O.iloc[j+1][k];prev=C.iloc[j][k]
    blocked=not np.isfinite(op) or (H.iloc[j+1][k]==L.iloc[j+1][k] and op/prev-1<=-.09)
    for h in range(21):
     q=j+1+h
     if q>=len(dates) or dates[q][:4]!=y:continue
     c=C.iloc[q][k]
     reason='blocked' if blocked else 'corporate_event' if ev.iloc[j+1:q+1][k].any() else 'missing' if not np.isfinite(c) else 'ok'
     gross=100*(1-c/op) if reason=='ok' else np.nan
     net=gross-100*(.003+.0008+.000399*(1+c/op)) if reason=='ok' else np.nan
     rows.append(dict(episode=dates[i],signal=dates[j],entry=entry,timing=timing,model=model,rank=rank,ticker=k,h=h,reason=reason,net=net))
out=P('rebound_research');out.mkdir(exist_ok=True)
f=pd.DataFrame(rows);a=pd.DataFrame(audit);a.to_csv(out/'signals.csv',index=False);f.to_csv(out/'trades.csv',index=False)
f['year']=f.entry.str[:4].astype(int);f['split']=np.select([f.year<=2022,f.year<=2024],['train','validation'],default='holdout')
summary=[]
for key,g in f.groupby(['timing','model','split','h']):
 for top in (2,5):
  z=g[g['rank']<=top];v=z.net.dropna()
  summary.append(dict(zip(['timing','model','split','h'],key),top=top,n=len(v),events=z.episode.nunique(),valid_events=z.loc[z.net.notna(),'episode'].nunique(),win=100*(v>0).mean(),mean=v.mean(),median=v.median(),avg_win=v[v>0].mean(),avg_loss=v[v<0].mean()))
s=pd.DataFrame(summary);s.to_csv(out/'summary.csv',index=False)
print('COVERAGE',len(dates),len(C.columns),'episodes',len(starts))
print('TRAIN TOP2 D5',s[(s.split=='train')&(s.h==5)&(s.top==2)].round(3).to_string(index=False))
print('TRAIN BASE RANKS D5')
print(f[(f.split=='train')&(f.timing=='T0')&(f.model=='10d')&(f.h==5)].groupby('rank').net.agg(n='count',win=lambda v:100*(v.dropna()>0).mean(),mean='mean',median='median').round(3).to_string())
print('TRAIN BASE TOP5 D5',s[(s.split=='train')&(s.h==5)&(s.top==5)&(s.timing=='T0')&(s.model=='10d')].round(3).to_string(index=False))
