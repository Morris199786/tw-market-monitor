# Exposure-timing test (v2 map C, defense->0) of FZ14 variants on 2008-11..2015 TAIEX and OTC; compare vs fixed exposure with same average.
import json, sys, numpy as np, itertools
sys.argv=[sys.argv[0],'/tmp/nm/_tmp.json']
exec(open('research/newmodel/fz_variants.py').read().split('W0=dict')[0])
import os
S0=d.index(os.environ.get('START',d[0])); _sc=score
score=lambda w,b: _sc(w,b)[S0:]
W0=dict(speed=.35,foreign=.25,breadth=.2,price=.2)
def mix(add):
    w={a:b*(1-.2*len(add)/ (1 if len(add)<2 else 1)) for a,b in W0.items()} if add else dict(W0)
    if add:
        k=.2 if len(add)==1 else .15; w={a:b*(1-k*len(add)) for a,b in W0.items()}
        for c in add: w[c]=k
    return w
def wC(s):
    if s<=35: return 2.5
    if s<55: return 2.5+(0.8-2.5)*(s-35)/20
    if s<70: return 0.3
    return 0.0
def expo(sc,on,off=50,days=2,step=1.0,cap=1.75):
    E=np.zeros(len(sc)); w=1.0; a=False; g=0
    for i in range(len(sc)):
        s=sc[i]
        if s>=on: a=True; g=0
        elif a:
            g=g+1 if s<off else 0
            if g>=days: a=False
        sm=sc[max(0,i-4):i+1].mean(); t=0.0 if a else min(wC(sm),cap)
        w=t if t<=w else min(t,w+step); E[i]=w
    return E
def run(px,E):
    r=px[1:]/px[:-1]-1; e=E[:-1]; nav=np.cumprod(1+e*r-np.maximum(e-1,0)*0.0625/245); nav=np.r_[1,nav]
    ny=(len(nav)-1)/245; return (nav[-1]**(1/ny)-1)*100,((nav/np.maximum.accumulate(nav))-1).min()*100
def test(px,E):
    c,m=run(px,E); avg=E[:-1].mean(); cf,mf=run(px,np.full(len(E),avg))
    return dict(cagr=round(c,1),mdd=round(m,1),avgE=round(avg*100),dCAGR=round(c-cf,1),dMDD=round(m-mf,1),passed=bool(m-mf>=10 and c-cf>=-1))
VAR={'current':[],'add_vol':['vol'],'add_margin_up_in_fall':['margin_up_in_fall'],'add_margin_drop':['margin_drop'],'add_trend60':['trend60'],'add_vol+margin_up':['vol','margin_up_in_fall'],'add_sox_dd60':['sox_dd60'],'add_sox_r5':['sox_r5']}
out={}
for name,add in VAR.items():
    sc=score(mix(add),True); rows=[]
    for on,days,step in itertools.product((55,60,65,70),(1,2,3),(0.25,1.0)):
        E=expo(sc,on,50,days,step); rows.append(dict(on=on,days=days,step=step,taiex=test(tw[S0:],E),otc=test(otc[S0:],E)))
    pt=sum(r['taiex']['passed'] for r in rows); po=sum(r['otc']['passed'] for r in rows)
    med=lambda k,mk: float(np.median([r[k][mk] for r in rows]))
    print(f"{name:22s} pass TAIEX {pt:2d}/24 OTC {po:2d}/24 | median dMDD TAIEX {med('taiex','dMDD'):5.1f} OTC {med('otc','dMDD'):5.1f} | median dCAGR TAIEX {med('taiex','dCAGR'):5.1f} OTC {med('otc','dCAGR'):5.1f}")
    out[name]=dict(weights=mix(add),rows=rows)
json.dump(out,open(os.environ.get('OUT','/tmp/nm/fz_timing.json'),'w'),indent=1)
