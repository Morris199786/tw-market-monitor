# Audit of the original FZ14 score (site light rule). For each red start: component points at that day, true vs false alarm.
# For each OTC >=10% decline: component points from peak to first red (why late).
import json, numpy as np, sys
sys.argv=['x']
exec(open('research/newmodel/fz_redesign.py').read().split("if __name__")[0])
W=W0; C={k:W[k]*comp(k) for k in W}
base=sum(C.values())
MEM=np.array([min(6,int((base[max(0,i-10):i]>=42).sum()))*2 for i in range(len(d))])
BON=np.array([3 if np.isfinite(Z[i]) and Z[i]<=-2 else 0 for i in range(len(d))])
s=base+MEM+BON+SEQ+fut; L=light(s)
parts={'速度':C['speed'],'外資':C['foreign'],'廣度':C['breadth'],'價格':C['price'],'累積':MEM,'序列':SEQ,'極端外資':BON,'期貨':fut}
in_ep=np.zeros(len(d),bool)
for a,b in EP: in_ep[a:b+1]=True
rows=[]
for i in range(1,len(d)):
    if L[i] and not L[i-1]:
        fut30=otc[i:i+31].min()/otc[i]-1
        rows.append(dict(date=d[i],false=bool(fut30>-0.05),in_decline=bool(in_ep[i]),score=round(float(s[i]),1),otc_next30_min=round(100*fut30,1),
            otc_prev20=round(100*(otc[i]/otc[max(0,i-20)]-1),1),**{k:round(float(v[i]),1) for k,v in parts.items()}))
def summ(sel,lab):
    print(lab,len(sel),' '.join(f"{k} {np.mean([r[k] for r in sel]):.1f}" for k in parts),f"| OTC 前20日 {np.mean([r['otc_prev20'] for r in sel]):.1f}%")
for per,(lo,hi) in PER.items():
    R=[r for r in rows if lo<=r['date']<=hi]
    print('==',per); summ([r for r in R if not r['false']],' 真示警'); summ([r for r in R if r['false']],' 誤報  ')
# What drives false alarms: dominant component (largest share) per false alarm
dom={}
for r in rows:
    if r['false']:
        k=max(['速度','外資','廣度','價格','累積','期貨'],key=lambda k:r[k]); dom[k]=dom.get(k,0)+1
print('誤報主因（最大成分）:',dom)
# How often false alarms come when OTC 20d change > -3% (i.e. market barely down)
fa=[r for r in rows if r['false']]; print('誤報時櫃買前20日跌幅 > -3% 的比例',round(100*np.mean([r['otc_prev20']>-3 for r in fa])),'% ; 真示警',round(100*np.mean([r['otc_prev20']>-3 for r in rows if not r['false']])),'%')
# Late / missed declines: at the day OTC is down 5% from peak, which parts were low
print('== 下跌到 -5% 那天的分數與成分（亮燈晚的原因）')
late=[]
for a,b in EP:
    k=next((i for i in range(a,b+1) if otc[i]/otc[a]-1<=-0.05),None)
    hit=next((i for i in range(a,b+1) if L[i]),None)
    if k is None: continue
    r=dict(peak=d[a],drop=round(100*(otc[b]/otc[a]-1),1),day5=d[k],score5=round(float(s[k]),1),first_red=d[hit] if hit is not None else None,
           drop_at_red=round(100*(otc[hit]/otc[a]-1),1) if hit is not None else None,**{p:round(float(v[k]),1) for p,v in parts.items()},
           pct20=round(float(F[d[k]]['c']['breadth']),1))
    late.append(r); print(' ',r)
json.dump(dict(alarms=rows,declines=late),open('/tmp/nm/fz_audit.json','w'),ensure_ascii=False,indent=1)
