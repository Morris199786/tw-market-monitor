# FZ14 score redesign: ablate each existing part and add 'below MA60' at a few weights. Judge on 2008-15 only by the two
# score users (VC-P2 exposure rule, v2 map C) on OTC and TAIEX, plus light metrics. 2016-18 / 2019-24 printed as reference.
import json, sys, numpy as np
src=open('research/newmodel/fz_score_mods_water.py').read()
exec(src.split("SEL=[")[0])
def score2(w, mem=True, seq=True, bonus=True):
    base=sum(w[k]*comp(k) for k in w); s=np.zeros(len(d))
    for i in range(len(d)):
        s[i]=base[i]+(min(6,int((base[max(0,i-10):i]>=42).sum()))*2 if mem else 0)+(3 if bonus and np.isfinite(Z[i]) and Z[i]<=-2 else 0)+(SEQ[i] if seq else 0)+fut[i]
    return s
def drop(k): x={a:b for a,b in W0.items() if a!=k}; t=sum(x.values()); return {a:b/t for a,b in x.items()}
def addb(w0,wt): x={a:b*(1-wt) for a,b in w0.items()}; x['below60']=wt; return x
VV={'current':(W0,{}),'拿掉速度':(drop('speed'),{}),'拿掉外資':(drop('foreign'),{'bonus':False,'seq':False}),'拿掉廣度':(drop('breadth'),{}),
    '拿掉價格':(drop('price'),{}),'拿掉累積':(W0,{'mem':False}),'拿掉序列':(W0,{'seq':False}),'拿掉極端外資':(W0,{'bonus':False}),
    '+季線下10%':(addb(W0,.10),{}),'+季線下15%':(addb(W0,.15),{}),'+季線下20%':(addb(W0,.20),{}),'+季線下25%':(addb(W0,.25),{})}
def evalv(w,kw):
    s=score2(w,**kw); L=light(s); r={}
    for p,(lo,hi) in PER.items():
        ii=[i for i,x in enumerate(d) if lo<=x<=hi]; a,b=ii[0],ii[-1]+1
        r[p]=dict(light=metrics(L,lo,hi))
        for rule,f in (('VCP2',vcp2),('v2',v2)):
            E=f(s); r[p][rule]=dict(otc=test(otc[a:b],E[a:b]),taiex=test(tw[a:b],E[a:b]))
    return r
def show(name,r,p='2008-15'):
    q=r[p]; l=q['light']
    return (f"{name:12s} {p} light pre {l['pre']:5.1f} cov {l['cov']:3d} false {l['false']:2d} | "
        +' | '.join(f"{rule} OTC {q[rule]['otc']['cagr']:5.1f}/{q[rule]['otc']['mdd']:6.1f} TW {q[rule]['taiex']['cagr']:5.1f}/{q[rule]['taiex']['mdd']:6.1f}" for rule in ('VCP2','v2')))
if __name__=='__main__':
    out={}
    for name,(w,kw) in VV.items():
        out[name]=evalv(w,kw); print(show(name,out[name]))
    json.dump(out,open('/tmp/nm/fz_redesign.json','w'),ensure_ascii=False,indent=1)
