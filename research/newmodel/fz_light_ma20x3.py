# 2008-15 only: release after 3 consecutive closes above MA20 vs frozen MA60 rule.
import json, sys, numpy as np
sys.argv=[sys.argv[0],'/tmp/nm/_tmp.json','/tmp/nm/otc_drops10_0815.json']
exec(open('research/newmodel/fz_light_grid.py').read().split("base=metrics")[0])
r1=np.r_[otc[1:]/otc[:-1]-1,0]; MA20,MA60=ma(20),ma(60)
ar=lambda m: round(((1+r1[m]).prod()**(245/max(1,m.sum()))-1)*100,1)
def run(N, k, M):
    st=np.zeros(len(d),bool); a=False; c=0
    for i in range(len(d)):
        c=c+1 if tw[i]>M[i] else 0
        if sc[i]>=65: a=True
        elif a and sc[i]<60 and c>=k: a=False
        st[i]=a
    return st
out={}
for lab,(k,M) in {'季線版 (MA60, 1天)':(1,MA60),'月線 1天':(1,MA20),'月線 連續3天':(3,MA20),'月線 連續2天':(2,MA20),'月線 連續5天':(5,MA20)}.items():
    st=run(0,k,M); m=metrics(st)
    rel=[i for i in range(1,len(d)) if st[i-1] and not st[i]]
    back=sum(1 for i in rel if st[i:i+21].any())
    fwd=[100*(otc[min(len(d)-1,i+20)]/otc[i]-1) for i in rel]
    out[lab]=dict(pre=m['avg_pre'],cov=m['coverage'],false=m['false'],n=m['n'],lit_days=round(100*st.mean()),lit_ret=ar(st),off_ret=ar(~st),
                  releases=len(rel),back_red_20d=back,otc_20d_after_release_median=round(float(np.median(fwd)),1))
    o=out[lab]; print(f"{lab:16s} pre {o['pre']:5.1f} cov {o['cov']}% false {o['false']}/{o['n']} lit {o['lit_days']}% | OTC ann lit {o['lit_ret']} off {o['off_ret']} | releases {o['releases']} back-to-red<=20d {o['back_red_20d']} OTC 20d after release med {o['otc_20d_after_release_median']}%")
json.dump(out,open('/tmp/nm/fz_light_ma20x3.json','w'),ensure_ascii=False,indent=1)
