import pandas as pd,json
from pathlib import Path
idx={}
for p,lo,hi in [('p2019_2020','2018-11-01','2020-12-31'),('p2021_2022','2021-01-01','2022-12-31'),('p2023_2024','2023-01-01','2024-12-31')]:
 idx.update({d:v for d,v in json.loads((Path('inputs/continuous-input-'+p)/'m7_historical_index.json').read_text()).items() if lo<=d<=hi})
x=pd.Series(idx,dtype=float).sort_index()
f=pd.read_csv('reset_research/trades.csv')
f=f[(f.pool=='D500_heat')&(f.entry<'2023-01-01')]
a=f[f.reentry=='A_once'];b=f[f.reentry=='B_reset3'].copy()
keys=set(zip(a.model,a.signal))
b['extra']=[(m,d) not in keys for m,d in zip(b.model,b.signal)]
b['market']=100*(b.exit.map(x)/b.signal.map(x)-1)
b['prior5']=100*(b.signal.map(x)/b.signal.map(x.shift(5))-1)
for model,g in b.groupby('model'):
 print('MODEL',model)
 for extra,z in g.groupby('extra'):
  q=z.groupby('signal').agg(entry=('entry','first'),exit=('exit','first'),market=('market','first'),prior5=('prior5','first'),short=('net','mean'),n=('net','count'))
  print('EXTRA',extra,'cycles',len(q),'market_up',100*(q.market>0).mean(),'market_mean',q.market.mean(),'market_median',q.market.median(),'short_mean',z.net.mean(),'short_median',z.net.median(),'short_win',100*(z.net.dropna()>0).mean())
  if extra:print(q.round(3).to_string())
 print('A_ONLY',a[(a.model==model)&~a.signal.isin(g.signal)].signal.unique())
