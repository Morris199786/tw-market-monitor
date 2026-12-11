import json,pathlib,pandas as pd,numpy as np
P=pathlib.Path
def read(p):return json.loads(P(p).read_text())
idx=pd.Series(read('m7_historical_index.json'),dtype=float).sort_index()
dates=idx.index
f=pd.read_csv('original/trades.csv')
f=f[(f.pool=='D500_heat')&(f.reentry=='A_once')&(f.model=='10d')].copy()
out=[]
for r in f.itertuples():
 if r.reason!='ok':continue
 k=str(r.ticker);k=k.zfill(4)
 i=dates.get_loc(r.entry);j=dates.get_loc(r.exit)
 def quote(d):
  for m in ('twse','tpex'):
   q=read('research_market_cache/'+d+'_'+m+'.json')['stocks'].get(k)
   if q:return q
  return {}
 q=quote(r.entry);op=float(q['open']);threshold=op*1.08; hard=op*1.10
 hit=None;fill=None;missing=False;locked=False;highs=[]; trigger=None; cover_date=r.exit
 for t in range(i,j+1):
  d=dates[t];q=quote(d)
  try:o,h,l,c=map(float,[q['open'],q['high'],q['low'],q['close']])
  except (ValueError,TypeError,KeyError):missing=True;break
  if not all(np.isfinite([o,h,l,c])) or min(o,h,l,c)<=0:missing=True;break
  highs.append(c)
  if h>=hard:
   hit=d;fill=max(o,hard);fill_date=d;trigger='intraday10'
   prev=quote(dates[t-1]).get('close')
   locked=bool(h==l and prev and o/float(prev)-1>=.09)
   break
  if t<j and c>=threshold:
   hit=d;fill_date=dates[t+1];q=quote(fill_date);trigger='close8'
   try:o,h,l=map(float,[q['open'],q['high'],q['low']])
   except (ValueError,TypeError,KeyError):missing=True;break
   if not all(np.isfinite([o,h,l])) or min(o,h,l)<=0:missing=True;break
   fill=o;locked=bool(h==l and o/c-1>=.09)
   break
 net=100*(1-fill/op-.003-.0008-.000399*(1+fill/op)) if hit and fill is not None else r.net
 if missing or locked:net=np.nan
 out.append(dict(entry=r.entry,exit=r.exit,ticker=k,rank=r.rank,original=r.net,stop_date=hit,trigger=trigger,cover_date=fill_date if hit else r.exit,entry_price=op,stop_price=threshold,fill=fill,new=net,missing=missing,locked=locked,max_close_adverse=100*(max(highs)/op-1) if highs else np.nan,split='train' if r.entry<'2023' else 'validation' if r.entry<'2025' else 'holdout'))
a=pd.DataFrame(out);a['delta']=a.new-a.original
a['washed']=(a.original>0)&(a.new<=0)
a['early_winner']=(a.original>0)&a.stop_date.notna()
p=P('stopmix_research');p.mkdir(exist_ok=True);a.to_csv(p/'trades.csv',index=False)
for name,g in a.groupby('split'):
 z=g[g.new.notna()]
 print('SPLIT',name,'n',len(g),'valid',len(z),'stopped',g.stop_date.notna().sum(),'original_winners',(g.original>0).sum(),'washed',g.washed.sum(),'missing',g.missing.sum(),'locked',g.locked.sum(),flush=True)
 for col in ['original','new']:
  v=z[col];print(col,'win',100*(v>0).mean(),'mean',v.mean(),'median',v.median(),'sum',v.sum(),'worst',v.min(),flush=True)
 print('TRIGGER_COUNTS',g.trigger.value_counts().to_dict(),'improved',int((g.delta>1e-8).sum()),'worsened',int((g.delta< -1e-8).sum()),'early_winners',int(g.early_winner.sum()),flush=True)
 if True:
  print('ALL TRAIN',g[['entry','exit','ticker','original','stop_date','cover_date','trigger','fill','new','delta','washed','locked']].round(3).to_string(index=False),flush=True)
