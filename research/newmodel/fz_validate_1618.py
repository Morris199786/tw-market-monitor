# One-time 2016-18 check of the frozen FZ14 light rule (see fz14_light_v2_preregistration.md). Inputs cut at 2018-12-31.
import json, numpy as np
F=json.load(open('/tmp/nm/feat_0818.json'))
B={r['date']:r for r in json.load(open('data/history/monitor-breadth-2008-2023.json'))['all'] if r['date']<='2018-12-31'}
d=[x for x in sorted(F) if B.get(x) and B[x].get('index_tpex')]
otc=np.array([B[x]['index_tpex'] for x in d],float); tw=np.array([F[x]['index'] for x in d],float)
fr=np.array([F[x]['foreign_raw'] for x in d],float)
s5=np.array([fr[max(0,i-4):i+1].sum() for i in range(len(d))]); Z=np.full(len(d),np.nan)
for i in range(65,len(d)):
    p=s5[i-60:i]; sd=p.std()
    if sd>0: Z[i]=(s5[i]-p.mean())/sd
W=dict(speed=.35,foreign=.25,breadth=.2,price=.2)
base=np.array([sum(W[k]*F[x]['c'][k] for k in W) for x in d])
sc=np.zeros(len(d))
for i in range(len(d)):
    seq=4 if max([F[d[j]]['warn5'] for j in range(max(0,i-10),i)],default=0)>=3 and F[d[i]]['drop5']>=12 else 0
    sc[i]=base[i]+min(6,int((base[max(0,i-10):i]>=42).sum()))*2+(3 if np.isfinite(Z[i]) and Z[i]<=-2 else 0)+seq
ma=lambda n: np.array([tw[max(0,i-n+1):i+1].mean() for i in range(len(d))]); MA20,MA60=ma(20),ma(60)
cur=np.zeros(len(d),bool); a=False
for i in range(len(d)): a = sc[i]>=65 or (a and sc[i]>=60); cur[i]=a
st=np.zeros(len(d),int); c=0
for i in range(len(d)):
    if sc[i]>=65: c=2
    elif c>=1 and sc[i]<60 and tw[i]>MA60[i]: c=0
    elif c==2 and sc[i]<60 and tw[i]>MA20[i]: c=1
    st[i]=c
new=st>=1
# events: OTC 10% zigzag, run on 2016-01..2018-12 only
S0=next(i for i,x in enumerate(d) if x>='2016-01-01'); x=otc[S0:]; dd=d[S0:]
TH=.10; pts=[]; mode=None; pi=ti=0
for i in range(len(x)):
    if mode in (None,'up'):
        if x[i]>x[pi]: pi=i
        if x[i]<=x[pi]*(1-TH): pts.append(('P',pi)); mode='down'; ti=i
    else:
        if x[i]<x[ti]: ti=i
        if x[i]>=x[ti]*(1+TH): pts.append(('T',ti)); mode='up'; pi=i
if mode=='down': pts.append(('T',ti))
EP=[(pts[k][1]+S0,pts[k+1][1]+S0) for k in range(len(pts)-1) if pts[k][0]=='P' and pts[k+1][0]=='T']
def metrics(L):
    pre=[];cov=[];rows=[]
    for p,t in EP:
        ii=range(p,t+1); hit=next((i for i in ii if L[i]),None)
        pr=100*(otc[hit]/otc[p]-1) if hit is not None else 100*(otc[t]/otc[p]-1)
        pre.append(pr); cov.append(100*L[p:t+1].mean())
        rows.append(dict(peak=d[p],trough=d[t],drop=round(100*(otc[t]/otc[p]-1),1),first=d[hit] if hit is not None else None,drop_at=round(pr,1),cov=round(cov[-1])))
    starts=[i for i in range(S0,len(d)) if L[i] and not L[i-1]]
    fa=[d[i] for i in starts if otc[i:i+31].min()/otc[i]-1>-0.05]
    return dict(avg_pre=round(float(np.mean(pre)),1),coverage=round(float(np.mean(cov))),false=len(fa),false_dates=fa,n=len(starts),
                lit_days=round(100*L[S0:].mean()),episodes=rows)
r1=np.r_[otc[1:]/otc[:-1]-1,0]
ar=lambda m: round(((1+r1[m]).prod()**(245/max(1,m.sum()))-1)*100,1) if m.sum() else None
mc,mn=metrics(cur),metrics(new)
reb=np.zeros(len(d),bool); reb[S0:]=st[S0:]==1
res=dict(events=len(EP),current=mc,frozen=mn,
    better_pre=mn['avg_pre']>=mc['avg_pre'],better_cov=mn['coverage']>mc['coverage'],better_false=mn['false']<=mc['false'],
    rebound_days=int(reb.sum()),rebound_ann_ret=ar(reb),red_ann_ret=ar(np.r_[np.zeros(S0,bool),st[S0:]==2]),off_ann_ret=ar(np.r_[np.zeros(S0,bool),st[S0:]==0]),
    cur_on_ret=ar(np.r_[np.zeros(S0,bool),cur[S0:]]),cur_off_ret=ar(np.r_[np.zeros(S0,bool),~cur[S0:]]),
    rebound_entries=[d[i] for i in range(S0,len(d)) if st[i]==1 and st[i-1]==2])
res['pass']=bool(res['better_pre'] and res['better_cov'] and res['better_false']); res['rebound_positive']=bool(res['rebound_ann_ret'] is not None and res['rebound_ann_ret']>0)
print(json.dumps(res,ensure_ascii=False,indent=1))
json.dump(res,open('/tmp/nm/fz_validate_1618.json','w'),ensure_ascii=False,indent=1)
