import json,pathlib,pandas as pd,numpy as np
P=pathlib.Path
def read(p):return json.loads(P(p).read_text())
idx=pd.Series(read('m7_historical_index.json'),dtype=float).sort_index()
dates=idx.index
f=pd.read_csv('original/trades.csv')
f=f[(f.pool=='D500_heat')&(f.reentry=='A_once')&(f.model=='10d')].copy()
out=[]
for variant,hard_pct,close_pct in [('I5',5,10000),('I8',8,10000),('C5',10000,5),('H1',9,7),('H2',10,7),('H3',10,8),('H4',11,8),('H5',12,9),('C7',10000,7),('C8',10000,8),('C9',10000,9)]:
 for r in f.itertuples():
  if r.reason!='ok':continue
  k=str(r.ticker);k=k.zfill(4)
  i=dates.get_loc(r.entry);j=dates.get_loc(r.exit)
  def quote(d):
   for m in ('twse','tpex'):
    q=read('research_market_cache/'+d+'_'+m+'.json')['stocks'].get(k)
    if q:return q
   return {}
  q=quote(r.entry);op=float(q['open']);threshold=op*(1+close_pct/100); hard=op*(1+hard_pct/100)
  hit=None;fill=None;missing=False;locked=False;highs=[];trigger=None;fill_date=None;blocked_days=[];pending=False
  # Persistent marketable cover order. On a locked session retry the next session.
  # A daily bar cannot prove queue execution; a non-one-price session is the proxy.
  for t in range(i,len(dates)):
   d=dates[t];q=quote(d)
   try:o,h,l,c=map(float,[q['open'],q['high'],q['low'],q['close']])
   except (ValueError,TypeError,KeyError):
    if pending:blocked_days.append(d);continue
    missing=True;break
   if not all(np.isfinite([o,h,l,c])) or min(o,h,l,c)<=0:
    if pending:blocked_days.append(d);continue
    missing=True;break
   prev=quote(dates[t-1]).get('close') if t else None
   one_price_up=bool(h==l and prev and o/float(prev)-1>=.09)
   highs.append(c)
   if pending:
    if one_price_up:
     locked=True;blocked_days.append(d);continue
    fill=o;fill_date=d;break
   if h>=hard:
    hit=d;trigger='intraday'
    if one_price_up:
     locked=True;blocked_days.append(d);pending=True;continue
    fill=max(o,hard);fill_date=d;break
   if t<j and c>=threshold:
    hit=d;trigger='close';pending=True;continue
   if t>=j:
    fill=c;fill_date=d;break
  net=100*(1-fill/op-.003-.0008-.000399*(1+fill/op)) if fill is not None and not missing else np.nan
  if hit is None and fill is not None and fill_date==r.exit:assert abs(net-r.net)<1e-7,(r,net)
  out.append(dict(variant=variant,entry=r.entry,exit=r.exit,ticker=k,rank=r.rank,original=r.net,stop_date=hit,trigger=trigger,cover_date=fill_date,entry_price=op,stop_price=threshold,fill=fill,new=net,missing=missing,locked=locked,blocked_days=';'.join(blocked_days),max_close_adverse=100*(max(highs)/op-1) if highs else np.nan,split='train' if r.entry<'2023' else 'validation' if r.entry<'2025' else 'holdout'))
a=pd.DataFrame(out)
assert a.new.notna().all(),a[a.new.isna()].to_string()
assert len(a)==72*a.variant.nunique()
a['delta']=a.new-a.original
case=a[(a.ticker=='4903')&(a.entry=='2024-09-09')]
assert len(case)==a.variant.nunique()
assert (case.cover_date=='2024-09-11').all(),case.to_string()
assert np.allclose(case.new,-15.41313242105264)
print('REGRESSION_4903',case[['variant','stop_date','cover_date','blocked_days','fill','new']].to_string(index=False),flush=True)
a['year']=a.entry.str[:4].astype(int)
a['washed']=(a.original>0)&(a.new<=0)
a['early']=a.stop_date.notna()&(a.original>0)
p=P('persistent_stop_research');p.mkdir(exist_ok=True);a.to_csv(p/'trades.csv',index=False)
for name,g in a.groupby('variant',sort=False):
 print('VARIANT',name,flush=True)
 for split,z in [('all',g),*list(g.groupby('split'))]:
  # event-balanced paired contribution; missing/locked fallback explicitly reported
  e=z.groupby('entry')[['original','new','delta']].mean()
  print('SPLIT',split,'n',len(z),'events',len(e),'base',round(z.original.mean(),4),'new',round(z.new.mean(),4),'median',round(z.new.median(),4),'win',round(100*(z.new>0).mean(),2),'worst',round(z.new.min(),4),'stops',int(z.stop_date.notna().sum()),'washed',int(z.washed.sum()),'early',int(z.early.sum()),'locked',int(z.locked.sum()),'missing',int(z.missing.sum()),'event_delta',round(e.delta.mean(),4),flush=True)
 # exclude entire events with largest and smallest original event returns
 e=g.groupby('entry')[['original','new','delta']].mean()
 trim=e.drop(index=list(set([e.original.idxmax(),e.original.idxmin()])))
 print('TRIM_EXTREME_EVENTS',round(trim.delta.mean(),4),'n',len(trim),flush=True)
 # worst-case exclusion of biggest improvement and biggest deterioration
 trim2=e.drop(index=list(set([e.delta.idxmax(),e.delta.idxmin()])))
 print('TRIM_DELTA_EVENTS',round(trim2.delta.mean(),4),flush=True)
 print('LEAVE_YEAR_OUT',[(int(y),round(g[g.year!=y].groupby('entry').delta.mean().mean(),4)) for y in sorted(g.year.unique())],flush=True)
 # leave one full event out; no parameter selection
 loo=[e.drop(index=d).delta.mean() for d in e.index]
 print('LOO_EVENT_RANGE',round(min(loo),4),round(max(loo),4),flush=True)
 # cluster bootstrap of event-level paired improvement: descriptive only
 rng=np.random.default_rng(20261211)
 vals=e.delta.to_numpy()
 boot=rng.choice(vals,size=(10000,len(vals)),replace=True).mean(axis=1)
 print('EVENT_BOOTSTRAP_95',np.quantile(boot,[.025,.975]).round(4).tolist(),flush=True)
