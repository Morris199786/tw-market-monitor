# Downstream check: how the score variants change exposure of the two score users (VC-P2 rule, new v2 map C),
# applied to the index itself (TAIEX and OTC), by period. Compared with a fixed exposure at the same average.
import json, numpy as np
exec(open('research/newmodel/fz_score_mods.py').read().split("out={}")[0])
def vcp2(s):
    E=np.zeros(len(s)); w=1.0; dfs=False; g=0
    for i in range(len(s)):
        if s[i]>=70: dfs=True; g=0
        elif dfs:
            g=g+1 if s[i]<50 else 0
            if g>=3: dfs=False
        t=0.25 if dfs else 1+min(1,max(0,(55-s[i])/20)); w=min(t,w+0.25); E[i]=w
    return E
def wC(x):
    if x<=35: return 2.5
    if x<55: return 2.5+(0.8-2.5)*(x-35)/20
    if x<70: return 0.3
    return 0.0
def v2(s):
    E=np.zeros(len(s)); w=1.0; dfs=False; g=0
    for i in range(len(s)):
        if s[i]>=70: dfs=True; g=0
        elif dfs:
            g=g+1 if (s[i]<60 or tw[i]>np.mean(tw[max(0,i-19):i+1])) else 0
            if g>=2: dfs=False
        sm=s[max(0,i-4):i+1].mean(); t=0.0 if dfs else min(wC(sm),1.75); w=t if t<=w else min(t,w+0.25); E[i]=w
    return E
def run(px,E):
    r=px[1:]/px[:-1]-1; e=E[:-1]; nav=np.r_[1,np.cumprod(1+e*r-np.maximum(e-1,0)*0.0625/245)]
    ny=(len(nav)-1)/245; return (nav[-1]**(1/ny)-1)*100,((nav/np.maximum.accumulate(nav))-1).min()*100
def test(px,E):
    c,m=run(px,E); a=E[:-1].mean(); cf,mf=run(px,np.full(len(E),a))
    return dict(cagr=round(c,1),mdd=round(m,1),avgE=round(a*100),dC=round(c-cf,1),dM=round(m-mf,1))
SEL=['current','+距季線 15%','紅燈後季線下 +15 分','+季線下 15%','+距季線 15% & 記憶 20 天']
out={}
for name in SEL:
    s=score(*V[name]); out[name]={}
    for rule,f in (('VCP2',vcp2),('v2',v2)):
        E=f(s)
        for p,(lo,hi) in PER.items():
            ii=[i for i,x in enumerate(d) if lo<=x<=hi]; a,b=ii[0],ii[-1]+1
            out[name][f'{rule} {p}']=dict(otc=test(otc[a:b],E[a:b]),taiex=test(tw[a:b],E[a:b]))
for rule in ('VCP2','v2'):
    print('==',rule,'(OTC: CAGR / MDD / avgE / vs fixed dCAGR dMDD)')
    for name in SEL:
        print(f"  {name:22s}",' | '.join(f"{p} {out[name][f'{rule} {p}']['otc']['cagr']:5.1f}/{out[name][f'{rule} {p}']['otc']['mdd']:6.1f}/{out[name][f'{rule} {p}']['otc']['avgE']}% d {out[name][f'{rule} {p}']['otc']['dC']:+.1f} {out[name][f'{rule} {p}']['otc']['dM']:+.1f}" for p in PER))
    print('  TAIEX:')
    for name in SEL:
        print(f"  {name:22s}",' | '.join(f"{p} {out[name][f'{rule} {p}']['taiex']['cagr']:5.1f}/{out[name][f'{rule} {p}']['taiex']['mdd']:6.1f} d {out[name][f'{rule} {p}']['taiex']['dC']:+.1f} {out[name][f'{rule} {p}']['taiex']['dM']:+.1f}" for p in PER))
json.dump(out,open('/tmp/nm/fz_score_mods_water.json','w'),ensure_ascii=False,indent=1)
