import json,pathlib,pandas as pd,numpy as np
P=pathlib.Path
idx={};sig={}
for p,lo,hi in [('p2019_2020','2018-11-01','2020-12-31'),('p2021_2022','2021-01-01','2022-12-31')]:
 root=P('inputs/continuous-input-'+p)
 for name,dest in [('m7_historical_index.json',idx),('fz14_research_signals.json',sig)]:
  dest.update({d:v for d,v in json.loads((root/name).read_text()).items() if lo<=d<=hi})
x=pd.Series(idx,dtype=float).sort_index()
f=pd.DataFrame.from_dict(sig,orient='index').reindex(x.index)
print('FIELDS',list(f.columns))
red=f.level.eq(3).astype(float).where(f.ready.eq(True))
t=red.rolling(3,min_periods=3).sum().eq(3)
starts=t&~t.shift(1,fill_value=False)
a=pd.DataFrame({'score':f.score,'score_delta2':f.score.diff(2),'score_delta3':f.score.diff(3),'prior5':100*x.pct_change(5),'prior10':100*x.pct_change(10),'ma20_bias':100*(x/x.rolling(20).mean()-1),'breadth20':f.pct20,'breadth_delta5':-f.drop5})
for h in [0,1,3,5,10,15,20]:
 a['D'+str(h)]=100*(x.shift(-h-1)/x-1)
 # Match original screen: outcome must remain within entry calendar year.
 a['D'+str(h)]=a['D'+str(h)].where(pd.Series(x.index,index=x.index).shift(-h-1).str[:4]==pd.Series(x.index,index=x.index).shift(-1).str[:4])
a=a.loc[starts & (pd.Series(x.index,index=x.index).shift(-1)>='2019-01-02')].copy()
assert len(a)==20,len(a)
print('ALL EVENTS',a.round(2).to_string(),flush=True)
print('D5 GROUP MEDIANS',a.groupby(a.D5.lt(0))[['score','score_delta2','score_delta3','prior5','prior10','ma20_bias','breadth20','breadth_delta5']].median().round(2).to_string(),flush=True)
for key in ['score_delta2','score_delta3','prior5','prior10','ma20_bias','breadth20','breadth_delta5','score']:
 # Descriptive sign split for changes; median split otherwise, no threshold search.
 cut=0 if key in ['score_delta2','score_delta3','breadth_delta5'] else a[key].median()
 for side,group in [('lower',a[a[key]<cut]),('upper',a[a[key]>=cut])]:
  v=group.D5.dropna();w=group.D10.dropna()
  print('GROUP',key,round(cut,3),side,len(v),round(100*v.lt(0).mean(),2),round(v.mean(),2),round(v.median(),2),len(w),round(100*w.lt(0).mean(),2),round(w.mean(),2),round(w.median(),2),flush=True)
a.to_csv('red3_events.csv')
