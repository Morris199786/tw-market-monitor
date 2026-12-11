import json,pathlib,pandas as pd,urllib.request,urllib.parse,time
P=pathlib.Path
idx={};sig={}
for p,lo,hi in [('p2019_2020','2018-11-01','2020-12-31'),('p2021_2022','2021-01-01','2022-12-31'),('p2023_2024','2023-01-01','2024-12-31'),('p2025_2026','2025-01-01','2026-12-02')]:
 root=P('inputs/continuous-input-'+p)
 for name,dest in [('m7_historical_index.json',idx),('fz14_research_signals.json',sig)]:
  dest.update({d:v for d,v in json.loads((root/name).read_text()).items() if lo<=d<=hi})
x=pd.Series(idx,dtype=float).sort_index()
f=pd.DataFrame.from_dict(sig,orient='index').reindex(x.index)
red=f.level.eq(3).astype(float).where(f.ready.eq(True))
t=red.rolling(3,min_periods=3).sum().eq(3)
starts=t&~t.shift(1,fill_value=False)
events=[i for i in range(len(x)-6) if starts.iloc[i] and x.index[i+1]>='2019-01-02']
print('EVENTS',len(events),[x.index[i] for i in events],flush=True)
needed={x.index[j] for i in events for j in range(i,i+7)}
months=sorted({d[:7] for d in needed})
otc={}
for month in months:
 y,m=month.split('-')
 urls=['https://www.tpex.org.tw/www/zh-tw/afterTrading/dailyTradingIndex?'+urllib.parse.urlencode({'date':month+'/01','response':'json'}).replace('%2F','/'), 'https://www.tpex.org.tw/web/stock/aftertrading/daily_trading_index/st41_result.php?'+urllib.parse.urlencode({'l':'zh-tw','d':str(int(y)-1911)+'/'+m,'o':'json'})]
 for url in urls:
  try:
   req=urllib.request.Request(url,headers={'User-Agent':'Mozilla/5.0','Accept':'application/json'})
   a=json.loads(urllib.request.urlopen(req,timeout=25).read())
   tables=a.get('tables',[]) or [a]
   for table in tables:
    fields=table.get('fields',table.get('columnNames',[]))
    rows=table.get('data',table.get('aaData',[]))
    if not fields or not rows:continue
    col=next((i for i,k in enumerate(fields) if '指數' in str(k) and '漲跌' not in str(k) and '報酬' not in str(k)),None)
    if col is None:continue
    for r in rows:
     parts=str(r[0]).replace('-','/').split('/')
     if len(parts)!=3:continue
     yy,mm,dd=map(int,parts)
     if yy<1911:yy+=1911
     d=f'{yy:04d}-{mm:02d}-{dd:02d}'
     if d[:7]==month:otc[d]=float(str(r[col]).replace(',',''))
   if all(d in otc for d in needed if d[:7]==month):
    print('MONTH OK',month,flush=True);break
  except Exception as e:print('FETCH ERROR',month,str(e),flush=True)
  time.sleep(1)
missing=sorted(needed-set(otc));assert not missing,missing
rows=[]
for i in events:
 for h in range(6):
  j=i+h+1;d=x.index[i];e=x.index[j]
  rows.append({'signal':d,'day':h,'twse':100*(x.iloc[j]/x.iloc[i]-1),'otc':100*(otc[e]/otc[d]-1)})
a=pd.DataFrame(rows)
a.to_csv('red3_otc_events.csv',index=False)
for key,g in [('all',a),('exclude_2020_03_11',a[a.signal!='2020-03-11']),('2019_2022',a[a.signal<'2023']),('2023_2024',a[(a.signal>='2023')&(a.signal<'2025')]),('2025_2026',a[a.signal>='2025'])]:
 print('RESULT',key,flush=True)
 for h,z in g.groupby('day'):
  print(h,len(z),*[round(v,3) for k in ['twse','otc'] for v in [z[k].mean(),z[k].median(),100*(z[k]<0).mean()]],flush=True)
