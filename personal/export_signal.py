"""Export only shared, completed market data. No personal account information."""
import json,math,os,sys
from pathlib import Path
from datetime import date
def read(p):return json.loads(Path(p).read_text())
def build():
 t=read('data/stock_trend.json');m=read('data/market_monitor.json');a=read('data/ai_m7_live.json');r=read('fz14_research_signals.json')
 d=t['as_of_date'];expected=sorted(x['date'] for x in m['raw'] if x.get('index'))[-1]
 assert t['price_mode']=='completed_close' and t['strength_model']['model']=='M7' and d==expected==a['next_decision']['signal_date']
 assert r[d]['ready'] and abs(r[d]['score']-a['next_decision']['score'])<1e-8
 days=sorted(k for k in r if k<=d)
 assert days[-1]==d and all(math.isfinite(r[k]['score']) for k in days)
 universe={str(s['ticker']) for g in read('data/heatmap.json')['sectors'] for s in g['stocks']}
 assert t['strength_model']['universe']==len(universe)
 stocks={}
 for k in sorted(universe):
  x=t['stocks'].get(k,{})
  s=x.get('strength') or {}
  candle=read('data/daily_k/'+k+'.json') if Path('data/daily_k/'+k+'.json').exists() else {}
  raw=next((b.get('close') for b in reversed(candle.get('bars',[])) if b.get('time')==d),None)
  # Never substitute an old close or assume a missing raw price is tradable.
  if not isinstance(raw,(float,int)) or not math.isfinite(raw) or raw<=0:continue
  # The production ranking uses the same completed-close series. Reject any
  # mismatch for eligible names until adjustment factors are explicitly resolved.
  if s.get('eligible') and abs(s['close']-raw)>max(.011,raw*.00001):raise RuntimeError('price basis mismatch '+k)
  stocks[k]={'name':x.get('name',k),'close':raw,'eligible':bool(s.get('eligible')),'score':s.get('score'),'valid':bool(s),'near_high':s.get('near_high'),'relative15':bool(s.get('relative15'))}
 ranked=sorted((k for k,v in stocks.items() if v['eligible']),key=lambda k:(-stocks[k]['score'],k))
 assert ranked==a['next_decision']['ranked'],'ranking coverage mismatch'
 from fh25_features import features
 ma20=features('data',days,stocks)
 for k,v in stocks.items():v['ma20']=ma20[k]
 if d>='2026-12-08':
  assert a['next_decision']['model_version']=='VC-P2', 'Website cutover not ready'
  for k,v in stocks.items():v['vc_eligible']=(t['stocks'].get(k,{}).get('strength') or {}).get('vc_p2',{}).get('eligible')
  assert all(isinstance(v['vc_eligible'],bool) for v in stocks.values() if v['eligible']), 'VC-P2 incomplete'
 return {**({'margin_model':'VC-P2'} if d>='2026-12-08' else {}),'cash_model':'F-H2.5','date':d,'scores':[r[k]['score'] for k in days],'score_dates':days,'stocks':stocks,'source':'M7/FZ14 completed close','schema':1}
if __name__=='__main__':
 p=build();Path('personal/shared_signal.json').write_text(json.dumps(p,ensure_ascii=False,allow_nan=False,separators=(',',':')))
 print('PERSONAL_SIGNAL',p['date'],len(p['stocks']),len(p['scores']))
