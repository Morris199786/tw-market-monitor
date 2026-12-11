import json,pathlib,pandas as pd,numpy as np
P=pathlib.Path
def read(p):return json.loads(P(p).read_text())
idx=pd.Series(read('m7_historical_index.json'),dtype=float).sort_index()
dates=idx.index
f=pd.read_csv('original/trades.csv')
f=f[(f.reentry=='A_once')&(f.model=='10d')].copy()
out=[]
for variant,hard_pct,close_pct in [('C8',10000,8)]:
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
  out.append(dict(pool=r.pool,variant=variant,entry=r.entry,exit=r.exit,ticker=k,rank=r.rank,original=r.net,stop_date=hit,trigger=trigger,cover_date=fill_date,entry_price=op,stop_price=threshold,fill=fill,new=net,missing=missing,locked=locked,blocked_days=';'.join(blocked_days),max_close_adverse=100*(max(highs)/op-1) if highs else np.nan,split='train' if r.entry<'2023' else 'validation' if r.entry<'2025' else 'holdout'))
a=pd.DataFrame(out)
assert a.new.notna().all(),a[a.new.isna()].to_string()
assert len(a[a.pool=='D500_heat'])==72
assert len(a)==len(f[f.reason=='ok'])
a['delta']=a.new-a.original
case=a[(a.pool=='D500_heat')&(a.ticker=='4903')&(a.entry=='2024-09-09')]
assert len(case)==a.variant.nunique()
assert (case.cover_date=='2024-09-11').all(),case.to_string()
assert np.allclose(case.new,-15.41313242105264)
print('REGRESSION_4903',case[['variant','stop_date','cover_date','blocked_days','fill','new']].to_string(index=False),flush=True)
a['year']=a.entry.str[:4].astype(int)
a['washed']=(a.original>0)&(a.new<=0)
a['early']=a.stop_date.notna()&(a.original>0)
p=P('allpool_stop_research');p.mkdir(exist_ok=True);a.to_csv(p/'trades.csv',index=False)
# Compare fixed nominal exposure, no reallocation of invalid legs.
f['split']=np.select([f.entry<'2023',f.entry<'2025'],['train','validation'],default='holdout')
for name,g in a.groupby('pool'):
 print('POOL',name,flush=True)
 for split,z in [('all',g),*list(g.groupby('split'))]:
  raw=f[f.pool==name]
  if split!='all':raw=raw[raw.split==split]
  print('SPLIT',split,'n',len(z),'excluded',len(raw)-len(z),'events',raw.entry.nunique(),'base_mean',round(z.original.mean(),4),'mean',round(z.new.mean(),4),'median',round(z.new.median(),4),'win',round(100*(z.new>0).mean(),3),'worst',round(z.new.min(),4),'avg_win',round(z.new[z.new>0].mean(),4),'avg_loss',round(z.new[z.new<0].mean(),4),'stops',int(z.stop_date.notna().sum()),'washed',int(z.washed.sum()),'locked',int(z.locked.sum()),'base_pnl25',round(z.original.sum()*7500,2),'pnl25',round(z.new.sum()*7500,2),flush=True)
 for y,z in g.groupby('year'):
  print('YEAR',int(y),'n',len(z),'mean',round(z.new.mean(),4),'pnl25',round(z.new.sum()*7500,2),flush=True)
 # pair across scheduled dates: invalid trades carry zero nominal contribution; report counts separately
b=a.groupby(['pool','entry']).new.sum().unstack(0).fillna(0)/2
delta=b.all_market-b.D500_heat
print('POOL_EVENT_COMPARISON',len(delta),'mean',delta.mean(),'median',delta.median(),'all_market_better',int((delta>0).sum()),'ties',int((delta==0).sum()),flush=True)
print('LEAVE_YEAR_OUT_POOL',[(y,round(delta[~delta.index.str.startswith(y)].mean(),4)) for y in sorted(set(delta.index.str[:4]))],flush=True)
rng=np.random.default_rng(20261211)
print('POOL_BOOTSTRAP_95',np.quantile(rng.choice(delta.to_numpy(),size=(10000,len(delta)),replace=True).mean(axis=1),[.025,.975]).round(4).tolist(),flush=True)
print('INVALID',f[f.reason!='ok'][['pool','entry','ticker','reason']].to_string(index=False),flush=True)
