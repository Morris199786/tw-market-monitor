# Fixes aimed at the audited weaknesses (tuning on 2008-15 only):
#  W1 price risk looks at TAIEX only -> OTC-led declines light late/never. Fix: price = max(TAIEX, OTC) drawdown from 120d high.
#  W2 speed (breadth falling fast) drives most false alarms, firing before any price damage. Fix: scale speed by
#     min(1, dd20/G), dd20 = max(TAIEX, OTC) % below their 20-day high.
import json, numpy as np, sys, itertools
sys.argv=['x']
exec(open('research/newmodel/fz_redesign.py').read().split("if __name__")[0])
cl=lambda x: np.clip(x,0,100)
def ddN(px,n): return np.array([100*(1-px[i]/px[max(0,i-n+1):i+1].max()) for i in range(len(px))])
tw120,otc120,tw20,otc20=ddN(tw,120),ddN(otc,120),ddN(tw,20),ddN(otc,20)
price_max=cl(100*(np.maximum(tw120,otc120)-1)/13)
EXTRA['price_max']=price_max
def mk(price='price', gate=None):
    w=dict(W0); 
    if price!='price': w[price]=w.pop('price')
    if gate:
        g=np.minimum(1,np.maximum(tw20,otc20)/gate); EXTRA['speed_g']=comp('speed')*g; w['speed_g']=w.pop('speed')
    return score2(w)
def table(s):
    L=light(s); r={}
    for p,(lo,hi) in PER.items():
        inp=np.array([lo<=x<=hi for x in d]); yrs=inp.sum()/245; eps=[]
        for a,b in EP:
            if not lo<=d[a]<=hi: continue
            hit=next((i for i in range(a,b+1) if L[i]),None); eps.append((hit,a,b))
        hits=[100*(otc[h]/otc[a]-1) for h,a,b in eps if h is not None]
        starts=[i for i in range(1,len(d)) if inp[i] and L[i] and not L[i-1]]
        fa=sum(1 for i in starts if otc[i:i+31].min()/otc[i]-1>-0.05)
        r[p]=dict(drop_at=round(float(np.mean(hits)),1),cov=round(float(np.mean([100*L[a:b+1].mean() for h,a,b in eps]))),missed=sum(h is None for h,a,b in eps),
                  false=fa,fpy=round(fa/yrs,1),lit=round(100*L[inp].mean()),otc_lit=ar(L&inp),otc_unlit=ar(~L&inp),
                  firsts=[(d[a],d[h] if h is not None else None,round(100*(otc[h]/otc[a]-1),1) if h is not None else None) for h,a,b in eps])
    return r
V={'現行':mk(),'價格看加權與櫃買':mk('price_max')}
for g in (2,3,5): V[f'速度需價格確認 {g}%']=mk(gate=g)
for g in (2,3,5): V[f'兩者合併 {g}%']=mk('price_max',g)
out={}
for n,s in V.items():
    out[n]=table(s)
    print(f"{n:16s}",' || '.join(f"{p}: 已跌 {o['drop_at']:5.1f} 佔比 {o['cov']:3d}% 漏 {o['missed']} 誤報 {o['false']:2d}({o['fpy']}/年) 紅燈 {o['lit']:2d}% 櫃買 紅 {o['otc_lit']} 非紅 {o['otc_unlit']}" for p,o in out[n].items()))
print('combos tried:',len(V)-1)
json.dump(out,open('/tmp/nm/fz_fix.json','w'),ensure_ascii=False,indent=1)
