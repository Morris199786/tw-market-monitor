import json, numpy as np, itertools
J=json.load(open('/tmp/nm/fz_0815.json')); d=sorted(J); idx=np.array([J[x]['index'] for x in d],float); sc=np.array([np.nan if J[x]['score'] is None else J[x]['score'] for x in d])
i0=next(i for i in range(len(d)) if np.isfinite(sc[i]) and np.isfinite(sc[i-1]) and i>130); i1=len(d)-1
r=idx[1:]/idx[:-1]-1
ma=lambda n: np.array([idx[max(0,k-n+1):k+1].mean() for k in range(len(idx))])
ma20,ma60=ma(20),ma(60)
def wC(s):
    if s<=35: return 2.5
    if s<55: return 2.5+(0.8-2.5)*(s-35)/20
    if s<70: return 0.3
    return 0.0
def run(series):
    nav=1.0; navs=[1.0]
    for i in range(i0,i1+1):
        e=series(i-1); nav*=1+e*r[i-1]-max(e-1,0)*0.0625/245; navs.append(nav)
    navs=np.array(navs); ny=(len(navs)-1)/245
    return (navs[-1]**(1/ny)-1)*100, ((navs/np.maximum.accumulate(navs))-1).min()*100
def make(kind='v2', on=70, off=60, days=2, ma20rel=True, gate60=False, step=0.25, guard=False, cap=1.75):
    E={}; w=1.0; dfs=False; good=0
    for i in range(i0-10,i1+1):
        s=sc[i]
        if not np.isfinite(s): E[i]=w; continue
        trig = s>=on and (not gate60 or idx[i]<ma60[i])
        if trig: dfs=True; good=0
        elif dfs:
            ok = s<off or (ma20rel and idx[i]>ma20[i]); good=good+1 if ok else 0
            if good>=days: dfs=False
        if kind=='vcp2':
            g=0.25 if dfs else 1+max(0,min(1,(55-s)/20)); w=min(g,w+0.25)
        else:
            sm=np.nanmean(sc[i-4:i+1]); g=0.0 if dfs else min(wC(sm),cap); w=g if g<=w else min(g,w+step)
        E[i]=w
    return E
def evaluate(E):
    c,m=run(lambda i:E[i]); avg=np.mean([E[i-1] for i in range(i0,i1+1)]); cf,mf=run(lambda i:avg)
    return dict(cagr=round(c,1),mdd=round(m,1),avgE=round(avg*100),fixed_cagr=round(cf,1),fixed_mdd=round(mf,1),dCAGR=round(c-cf,1),dMDD=round(m-mf,1),passed=bool(m-mf>=10 and c-cf>=-1))
res={}
res['VCP2 現行']=evaluate(make('vcp2',on=70,off=50,days=3,ma20rel=False))
res['新版v2 現行(無回撤保護)']=evaluate(make())
print('period',d[i0],d[i1]); [print(k,v) for k,v in res.items()]
grid=[]
for on,days,gate,step,off in itertools.product((65,70,75),(1,2,3),(False,True),(0.25,1.0),(50,60)):
    e=evaluate(make(on=on,days=days,gate60=gate,step=step,off=off)); e.update(on=on,days=days,gate60=gate,step=step,off=off); grid.append(e)
grid.sort(key=lambda x:(-x['passed'],-x['dCAGR']))
for g in grid[:15]: print(g)
print('passed',sum(g['passed'] for g in grid),'of',len(grid))
json.dump(dict(period=[d[i0],d[i1]],baseline=res,grid=grid),open('/tmp/nm/fz_opt.json','w'),ensure_ascii=False,indent=1)
