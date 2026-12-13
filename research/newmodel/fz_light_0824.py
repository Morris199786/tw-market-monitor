# Reference run (rule NOT changed): current site light vs frozen MA60-release light, 2008-2024, by period.
# Score = full FZ14 (futures layer adds from 2018-09-12). 2025-26 not loaded (inputs cut at 2024-12-31).
import json, numpy as np
J=json.load(open('/tmp/nm/fz_full_0824.json')); d=[x for x in sorted(J) if J[x]['score'] is not None]
sc=np.array([J[x]['score'] for x in d]); tw=np.array([J[x]['index'] for x in d]); otc=np.array([J[x]['otc'] for x in d])
lvl=np.array([J[x]['level'] for x in d]); MA60=np.array([tw[max(0,i-59):i+1].mean() for i in range(len(d))])
cur=lvl==3
new=np.zeros(len(d),bool); a=False
for i in range(len(d)):
    if sc[i]>=65: a=True
    elif a and sc[i]<60 and tw[i]>MA60[i]: a=False
    new[i]=a
TH=.10; pts=[]; mode=None; pi=ti=0
for i in range(len(otc)):
    if mode in (None,'up'):
        if otc[i]>otc[pi]: pi=i
        if otc[i]<=otc[pi]*(1-TH): pts.append(('P',pi)); mode='down'; ti=i
    else:
        if otc[i]<otc[ti]: ti=i
        if otc[i]>=otc[ti]*(1+TH): pts.append(('T',ti)); mode='up'; pi=i
if mode=='down': pts.append(('T',ti))
EP=[(pts[k][1],pts[k+1][1]) for k in range(len(pts)-1) if pts[k][0]=='P' and pts[k+1][0]=='T' and pts[k][1]>=20]
r1=np.r_[otc[1:]/otc[:-1]-1,0]
ar=lambda m: round(((1+r1[m]).prod()**(245/max(1,m.sum()))-1)*100,1) if m.sum() else None
PER={'2008-15':('2008','2015-12-31'),'2016-18':('2016','2018-12-31'),'2019-24':('2019','2024-12-31')}
out={}
for pn,(lo,hi) in PER.items():
    inp=np.array([lo<=x<=hi for x in d]); eps=[(p,t) for p,t in EP if lo<=d[p]<=hi]
    res={}
    for lab,L in (('current',cur),('frozen_MA60',new)):
        rows=[];pre=[];cov=[]
        for p,t in eps:
            hit=next((i for i in range(p,t+1) if L[i]),None)
            pr=100*(otc[hit]/otc[p]-1) if hit is not None else 100*(otc[t]/otc[p]-1); pre.append(pr); cov.append(100*L[p:t+1].mean())
            rows.append(dict(peak=d[p],trough=d[t],drop=round(100*(otc[t]/otc[p]-1),1),first=d[hit] if hit is not None else None,drop_at=round(pr,1),cov=round(cov[-1])))
        starts=[i for i in range(1,len(d)) if inp[i] and L[i] and not L[i-1]]
        fa=[d[i] for i in starts if otc[i:i+31].min()/otc[i]-1>-0.05]
        yrs=(inp.sum())/245
        res[lab]=dict(avg_pre=round(float(np.mean(pre)),1),coverage=round(float(np.mean(cov))),false=len(fa),false_per_year=round(len(fa)/yrs,1),
            n=len(starts),lit_days=round(100*L[inp].mean()),otc_lit=ar(L&inp),otc_unlit=ar(~L&inp),episodes=rows,false_dates=fa)
    out[pn]=res
    c,f=res['current'],res['frozen_MA60']
    print(f"{pn}: events {len(eps)} | current pre {c['avg_pre']} cov {c['coverage']}% false {c['false']} ({c['false_per_year']}/yr) lit {c['lit_days']}% OTC lit {c['otc_lit']} unlit {c['otc_unlit']} | frozen pre {f['avg_pre']} cov {f['coverage']}% false {f['false']} ({f['false_per_year']}/yr) lit {f['lit_days']}% OTC lit {f['otc_lit']} unlit {f['otc_unlit']}")
for e1,e2 in zip(out['2019-24']['current']['episodes'],out['2019-24']['frozen_MA60']['episodes']): print(' ',e1,'|',e2['first'],e2['drop_at'],e2['cov'])
print('2019-24 false current',out['2019-24']['current']['false_dates']); print('2019-24 false frozen',out['2019-24']['frozen_MA60']['false_dates'])
json.dump(out,open('/tmp/nm/fz_light_0824.json','w'),indent=1)
