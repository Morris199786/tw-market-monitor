import json,numpy as np
j=json.load(open('m7_2019_2020_comparison.json'))['variants']
for key,r in j.items():
 s=r['snapshots']; d={x['date']:x for x in r['decisions']}
 for a,b in [('2020-03-20','2020-04-30'),('2020-05-01','2020-06-30'),('2020-07-01','2020-12-31'),('2020-03-20','2020-12-31')]:
  q=[x for x in s if a<=x['date']<=b]; peak=200 if key.startswith('M7') else 100
  mean=lambda f:round(float(np.mean([f(x) for x in q])),2)
  print('DIAG',key,a,b,json.dumps(dict(days=len(q),score=mean(lambda x:x['score']),target=mean(lambda x:x['target']),actual=mean(lambda x:x['exposure']),risk_gap=mean(lambda x:peak-x['target']),execution_gap=mean(lambda x:x['target']-x['exposure']),positive_gap=mean(lambda x:max(0,x['target']-x['exposure'])),desired=mean(lambda x:len(d[x['date']]['desired'])),held=mean(lambda x:len(x['positions'])),under5=sum(len(d[x['date']]['desired'])<5 for x in q),red=sum(x['score']>=70 for x in q),target25=sum(x['target']<=25.001 for x in q),full_target=sum(x['target']>=peak-.001 for x in q),full5_gap=mean(lambda x:max(0,x['target']-x['exposure']) if len(d[x['date']]['desired'])==5 else 0),few_gap=mean(lambda x:max(0,x['target']-x['exposure']) if len(d[x['date']]['desired'])<5 else 0))))
 for x in s:
  if '2020-03-16'<=x['date']<='2020-05-15' and key.endswith(':6000000'):
   print('DAY',key,x['date'],round(x['score'],2),round(x['target'],2),round(x['exposure'],2),len(d[x['date']]['desired']),len(x['positions']))
