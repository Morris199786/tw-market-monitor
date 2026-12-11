import json,pathlib,pandas as pd,numpy as np
P=pathlib.Path
def read(p):return json.loads(P(p).read_text())
dates=sorted(read('m7_historical_index.json'))
a=pd.read_csv('original/trades.csv',dtype={'ticker':str})
a=a[(a.variant=='C8')&(a.new>=10)].copy()
print('COHORT',len(a), 'net >=10 at original actual exit',flush=True)
ev=read('evidence/event_evidence.json')
events={(x['event']['date'],str(x['event']['ticker'])) for x in ev}
rows=[]
for r in a.itertuples():
 k=r.ticker.zfill(4);i=dates.index(r.exit);op=r.entry_price
 def quote(d):
  for m in ('twse','tpex'):
   q=read('research_market_cache/'+d+'_'+m+'.json')['stocks'].get(k)
   if q:return q
  return {}
 q0=quote(r.exit);c0=q0.get('close')
 row=dict(ticker=k,entry=r.entry,D0_date=r.exit,actual_cover=r.cover_date,original_net=r.new,entry_price=op)
 for h in range(6):
  if i+h>=len(dates):break
  d=dates[i+h];q=quote(d);c=q.get('close')
  row[f'D{h}_date']=d
  if any((dd,k) in events for dd in dates[i+1:i+h+1]):row[f'D{h}_flag']='corporate_event';continue
  if not c or not c0:row[f'D{h}_flag']='missing';continue
  row[f'D{h}_close']=c
  row[f'D{h}_net']=100*(1-c/op-.003-.0008-.000399*(1+c/op))
  row[f'D{h}_stock_change']=100*(c/c0-1)
  row[f'D{h}_extra_pp']=100*(c0-c)/op*(1+.000399)
 rows.append(row)
b=pd.DataFrame(rows)
p=P('profit_extension');p.mkdir(exist_ok=True);b.to_csv(p/'trades.csv',index=False)
print('DETAIL_NET',b[['ticker','entry','D0_date','actual_cover','original_net']+[f'D{h}_net' for h in range(6)]].round(4).to_string(index=False),flush=True)
print('DETAIL_STOCK',b[['ticker','D0_date']+[f'D{h}_stock_change' for h in range(6)]].round(4).to_string(index=False),flush=True)
print('DETAIL_EXTRA',b[['ticker','D0_date']+[f'D{h}_extra_pp' for h in range(6)]].round(4).to_string(index=False),flush=True)
for h in range(6):
 v=b[f'D{h}_extra_pp'].dropna();n=b.loc[v.index,f'D{h}_net'];print('HORIZON',h,'n',len(v),'mean_extra',v.mean(),'median_extra',v.median(),'improved',int((v>0).sum()),'mean_net',n.mean(),'median_net',n.median(),'mean_stock',b.loc[v.index,f'D{h}_stock_change'].mean(),'median_stock',b.loc[v.index,f'D{h}_stock_change'].median(),flush=True)
print('FLAGS',b[[c for c in b if c.endswith('_flag')]].to_string(index=False),flush=True)
