# Align water map C breakpoints to the new score's distribution (percentile matching on 2008-15), then rerun timing tests.
import json, os, sys, numpy as np, itertools
sys.argv=[sys.argv[0],'/tmp/nm/_tmp.json']
exec(open('research/newmodel/fz_variants.py').read().split('W0=dict')[0])
W0=dict(speed=.35,foreign=.25,breadth=.2,price=.2)
WN={a:b*.7 for a,b in W0.items()}; WN['vol']=.15; WN['margin_up_in_fall']=.15
s_old=score(W0,True); s_new=score(WN,True)
sm=lambda s: np.array([s[max(0,i-4):i+1].mean() for i in range(len(s))])
def mapq(v, src, dst): return float(np.percentile(dst, (src<v).mean()*100))
bp={b: round(mapq(b, sm(s_old), sm(s_new)),1) for b in (35,55,70)}
off_new=round(mapq(50,s_old,s_new),1); on_new_equiv=round(mapq(65,s_old,s_new),1)
print('map C breakpoints old->new',bp,'off50->',off_new,'on65->',on_new_equiv)
def wmap(b):
    def f(s):
        if s<=b[35]: return 2.5
        if s<b[55]: return 2.5+(0.8-2.5)*(s-b[35])/(b[55]-b[35])
        if s<b[70]: return 0.3
        return 0.0
    return f
def expo(sc,wf,on,off,days=2,step=1.0,cap=1.75):
    E=np.zeros(len(sc)); w=1.0; a=False; g=0; S=sm(sc)
    for i in range(len(sc)):
        if sc[i]>=on: a=True; g=0
        elif a:
            g=g+1 if sc[i]<off else 0
            if g>=days: a=False
        t=0.0 if a else min(wf(S[i]),cap); w=t if t<=w else min(t,w+step); E[i]=w
    return E
def run(px,E):
    r=px[1:]/px[:-1]-1; e=E[:-1]; nav=np.r_[1,np.cumprod(1+e*r-np.maximum(e-1,0)*0.0625/245)]
    ny=(len(nav)-1)/245; return (nav[-1]**(1/ny)-1)*100,((nav/np.maximum.accumulate(nav))-1).min()*100
def test(px,E):
    c,m=run(px,E); avg=E[:-1].mean(); cf,mf=run(px,np.full(len(E),avg))
    return dict(cagr=round(c,1),mdd=round(m,1),avgE=round(avg*100),dCAGR=round(c-cf,1),dMDD=round(m-mf,1),passed=bool(m-mf>=10 and c-cf>=-1))
old={35:35,55:55,70:70}
cases={'current(on65,off50)':(s_old,old,65,50),'new raw map(on60,off50)':(s_new,old,60,50),**{f'new aligned map(on{o},off aligned)':(s_new,bp,o,off_new) for o in (53,55,57.5,60)}}
out=dict(breakpoints=bp,off_new=off_new,on65_equiv=on_new_equiv,res={})
for start in ('2008-07-16','2008-10-24'):
    S0=d.index(start)
    for name,(sc,b,on,off) in cases.items():
        rows=[]
        for days,step in itertools.product((1,2,3),(0.25,1.0)):
            E=expo(sc,wmap(b),on,off,days,step)[S0:]; rows.append(dict(days=days,step=step,taiex=test(tw[S0:],E),otc=test(otc[S0:],E)))
        md=lambda k,m: float(np.median([r[k][m] for r in rows]))
        pr=lambda k: sum(r[k]['passed'] for r in rows)
        print(start,f"{name:34s} pass TAIEX {pr('taiex')}/6 OTC {pr('otc')}/6 | med TAIEX cagr {md('taiex','cagr')} mdd {md('taiex','mdd')} avgE {md('taiex','avgE')} dC {md('taiex','dCAGR')} dM {md('taiex','dMDD')} | OTC cagr {md('otc','cagr')} mdd {md('otc','mdd')} dC {md('otc','dCAGR')} dM {md('otc','dMDD')}")
        out['res'][start+' '+name]=rows
json.dump(out,open('/tmp/nm/fz_align.json','w'),indent=1)
# where does the drawdown come from (days 2, step 1.0, full period)
for name,(sc,b,on,off) in [('current',(s_old,old,65,50)),('new aligned on57.5',(s_new,bp,57.5,off_new))]:
    E=expo(sc,wmap(b),on,off,2,1.0); px=otc; r=px[1:]/px[:-1]-1; nav=np.r_[1,np.cumprod(1+E[:-1]*r-np.maximum(E[:-1]-1,0)*0.0625/245)]
    ddv=nav/np.maximum.accumulate(nav)-1; t=ddv.argmin(); p=nav[:t+1].argmax()
    print(name,'OTC MDD',round(ddv[t]*100,1),d[p],'->',d[t],'avg exposure in that span',round(E[p:t].mean(),2))
    for e in json.load(open('/tmp/nm/otc_drops10_0815.json'))['episodes']:
        ii=[i for i,x in enumerate(d) if e['peak']<=x<=e['trough']]
        if ii: print('   ',e['peak'],e['drop'],'avgE',round(E[ii].mean(),2),'strategy',round(100*(nav[ii[-1]]/nav[ii[0]]-1),1))
# Release only when score is low AND TAIEX is back above its MA-N (one extra rule, N in 20/60/120)
def expo2(sc,wf,on,off,N,days=2,step=1.0,cap=1.75):
    E=np.zeros(len(sc)); w=1.0; a=False; g=0; S=sm(sc)
    for i in range(len(sc)):
        ma=tw[max(0,i-N+1):i+1].mean()
        if sc[i]>=on: a=True; g=0
        elif a:
            g=g+1 if (sc[i]<off and tw[i]>ma) else 0
            if g>=days: a=False
        t=0.0 if a else min(wf(S[i]),cap); w=t if t<=w else min(t,w+step); E[i]=w
    return E
print('--- release needs TAIEX > MA-N ---')
rel={}
for start in ('2008-07-16','2008-10-24'):
    S0=d.index(start)
    for name,(sc,b,on,off) in [('current',(s_old,old,65,50)),('new aligned on57.5',(s_new,bp,57.5,off_new))]:
        for N in (20,60,120):
            rows=[]
            for days,step in itertools.product((1,2,3),(0.25,1.0)):
                E=expo2(sc,wmap(b),on,off,N,days,step)[S0:]; rows.append(dict(days=days,step=step,taiex=test(tw[S0:],E),otc=test(otc[S0:],E)))
            md=lambda k,m: float(np.median([r[k][m] for r in rows])); pr=lambda k: sum(r[k]['passed'] for r in rows)
            print(start,f"{name:20s} MA{N:<3d} pass TAIEX {pr('taiex')}/6 OTC {pr('otc')}/6 | TAIEX cagr {md('taiex','cagr'):.1f} mdd {md('taiex','mdd'):.1f} dC {md('taiex','dCAGR'):.1f} dM {md('taiex','dMDD'):.1f} | OTC cagr {md('otc','cagr'):.1f} mdd {md('otc','mdd'):.1f} dC {md('otc','dCAGR'):.1f} dM {md('otc','dMDD'):.1f}")
            rel[f'{start} {name} MA{N}']=rows
json.dump(rel,open('/tmp/nm/fz_release_ma.json','w'),indent=1)
