# Change the FZ14 score itself (light rule unchanged: red at >=65, stays red while >=60). Design on 2008-15 only;
# 2016-18 and 2019-24 printed as reference. Futures layer (from 2018-09-12) is added back as (site score - site base score).
import json, numpy as np
F=json.load(open('/tmp/nm/feat_0824.json')); J=json.load(open('/tmp/nm/fz_full_0824.json'))
d=[x for x in sorted(F) if x in J and J[x]['score'] is not None]
otc=np.array([J[x]['otc'] for x in d]); tw=np.array([F[x]['index'] for x in d])
fut=np.array([J[x]['score']-J[x]['base'] for x in d])
fr=np.array([F[x]['foreign_raw'] for x in d]); s5=np.array([fr[max(0,i-4):i+1].sum() for i in range(len(d))]); Z=np.full(len(d),np.nan)
for i in range(65,len(d)):
    p=s5[i-60:i]; sd=p.std()
    if sd>0: Z[i]=(s5[i]-p.mean())/sd
SEQ=np.array([4 if max([F[d[j]]['warn5'] for j in range(max(0,i-10),i)],default=0)>=3 and F[d[i]]['drop5']>=12 else 0 for i in range(len(d))])
MA60=np.array([tw[max(0,i-59):i+1].mean() for i in range(len(d))])
EXTRA={'below60':np.where(tw<MA60,100.0,0.0)}
def comp(k): return EXTRA[k] if k in EXTRA else np.array([F[x]['c'][k] for x in d])
def score(w, mem=10, mem_below=None, redmem=0, redwin=40):
    base=sum(w[k]*comp(k) for k in w)
    s=np.zeros(len(d))
    for i in range(len(d)):
        m=mem_below if (mem_below and tw[i]<MA60[i]) else mem
        s[i]=base[i]+min(6,int((base[max(0,i-m):i]>=42).sum()))*2+(3 if np.isfinite(Z[i]) and Z[i]<=-2 else 0)+SEQ[i]+fut[i]
        if redmem and tw[i]<MA60[i] and (s[max(0,i-redwin):i]>=65).any(): s[i]+=redmem
    return s
def light(s):
    st=np.zeros(len(s),bool); a=False
    for i in range(len(s)): a = s[i]>=65 or (a and s[i]>=60); st[i]=a
    return st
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
def metrics(L,lo,hi):
    inp=np.array([lo<=x<=hi for x in d]); pre=[];cov=[]
    for p,t in EP:
        if not lo<=d[p]<=hi: continue
        hit=next((i for i in range(p,t+1) if L[i]),None)
        pre.append(100*(otc[hit]/otc[p]-1) if hit is not None else 100*(otc[t]/otc[p]-1)); cov.append(100*L[p:t+1].mean())
    starts=[i for i in range(1,len(d)) if inp[i] and L[i] and not L[i-1]]
    fa=sum(1 for i in starts if otc[i:i+31].min()/otc[i]-1>-0.05)
    return dict(pre=round(float(np.mean(pre)),1),cov=round(float(np.mean(cov))),false=fa,lit=round(100*L[inp].mean()),lit_ret=ar(L&inp),unlit_ret=ar(~L&inp))
W0=dict(speed=.35,foreign=.25,breadth=.2,price=.2)
def add(k,w): x={a:b*(1-w) for a,b in W0.items()}; x[k]=w; return x
V={'current':(W0,10),'+距季線 15%':(add('trend60',.15),10),'+距季線 25%':(add('trend60',.25),10),
   '價格→距季線':({**{a:b for a,b in W0.items() if a!='price'},'trend60':.2},10),
   '+季線下 15%':(add('below60',.15),10),'+季線下 25%':(add('below60',.25),10),
   '累積記憶 20 天':(W0,20),'+距季線 15% & 記憶 20 天':(add('trend60',.15),20),
   '季線下記憶拉長到 30 天':(W0,10,30),'紅燈後季線下 +10 分':(W0,10,None,10),'紅燈後季線下 +15 分':(W0,10,None,15),'紅燈後季線下 +20 分':(W0,10,None,20)}
out={}
for name,args in V.items():
    L=light(score(*args)); out[name]={p:metrics(L,*r) for p,r in PER.items()}
base=out['current']['2008-15']
for name,o in out.items():
    m=o['2008-15']; better=m['pre']>=base['pre'] and m['cov']>base['cov'] and m['false']<=base['false']
    o['all_three_better_0815']=bool(better) if name!='current' else None
    print(f"{'*' if better and name!='current' else ' '} {name:22s}", ' || '.join(f"{p}: pre {o[p]['pre']:5.1f} cov {o[p]['cov']:3d}% false {o[p]['false']:2d} lit {o[p]['lit']:2d}% OTC lit {o[p]['lit_ret']} unlit {o[p]['unlit_ret']}" for p in PER))
print('variants tried:',len(V)-1)
json.dump(out,open('/tmp/nm/fz_score_mods.json','w'),ensure_ascii=False,indent=1)
