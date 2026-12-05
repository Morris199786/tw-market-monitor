"""Independent settlement evidence; never modify trading signal payload or private records."""
import json,math
from pathlib import Path
def read(p):return json.loads(Path(p).read_text())
def valid(x):return isinstance(x,(int,float)) and not isinstance(x,bool) and math.isfinite(x)
def build():
 s=read('personal/shared_signal.json');d=s['date']
 dates=s['score_dates'];prev=dates[-2]
 def snapshot(day):
  q=read('data/history/stock-trend-market/'+day+'.json')
  assert q['date']==day and q['source']=='date-verified official TWSE + TPEx close'
  for market,n in [('twse',500),('tpex',300)]:
   assert sum(v.get('market')==market and valid(v.get('price')) and v['price']>0 for v in q['stocks'].values())>=n
  return q['stocks']
 a,b=snapshot(prev),snapshot(d)
 quotes={}
 for k,q in b.items():
  p=a.get(k,{}).get('price');c=q.get('price');change=q.get('change')
  if not all(valid(v) for v in (p,c,change)) or min(p,c)<=0:continue
  ref=c-change
  if ref<=0:continue
  if k in s['stocks'] and abs(c-s['stocks'][k]['close'])>max(.011,c*.00001):continue
  quotes[k]={'session':d,'close':c,'previousClose':p,'reference':ref,'corporateAction':abs(ref-p)>max(.011,p*.00001)}
 result={'schema':1,'session':d,'previousSession':prev,'source':'date-verified official TWSE + TPEx close; reference-price comparison','quotes':quotes,'taiex':next(r['index'] for r in read('data/market_monitor.json')['raw'] if r['date']==d)}
 if d>'2026-12-04':result['previousTaiex']=next(r['index'] for r in read('data/market_monitor.json')['raw'] if r['date']==prev)
 return result
if __name__=='__main__':
 p=build();Path('personal/close_evidence.json').write_text(json.dumps(p,ensure_ascii=False,allow_nan=False,separators=(',',':')))
 print('CLOSE_EVIDENCE',p['session'],len(p['quotes']),sum(q['corporateAction'] for q in p['quotes'].values()))
