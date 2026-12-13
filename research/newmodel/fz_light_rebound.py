# Two-step release on 2008-15: RED (score>=65) -> REBOUND (score<60 & TAIEX>MA20, still <=MA60) -> OFF (score<60 & TAIEX>MA60).
# Rebound back to RED if score>=65 again. Evaluate what happens to OTC in the REBOUND state.
import json, sys, numpy as np
sys.argv=[sys.argv[0],'/tmp/nm/_tmp.json','/tmp/nm/otc_drops10_0815.json']
exec(open('research/newmodel/fz_light_grid.py').read().split("base=metrics")[0])
r1=np.r_[otc[1:]/otc[:-1]-1,0]
def states(nr=20,nf=60):
    MR,MF=ma(nr),ma(nf); s=np.zeros(len(d),int); cur=0   # 0 off,1 rebound,2 red
    for i in range(len(d)):
        if sc[i]>=65: cur=2
        elif cur>=1 and sc[i]<60 and tw[i]>MF[i]: cur=0
        elif cur==2 and sc[i]<60 and tw[i]>MR[i]: cur=1
        s[i]=cur
    return s
ar=lambda m: round(((1+r1[m]).prod()**(245/max(1,m.sum()))-1)*100,1)
out={}
for nr in (10,20,40):
    s=states(nr); red=s==2; reb=s==1; anyon=s>=1
    starts=[i for i in range(1,len(d)) if s[i]==1 and s[i-1]==2]
    back=[i for i in starts if (s[i:i+21]==2).any()]
    fwd=[100*(otc[min(len(d)-1,i+20)]/otc[i]-1) for i in starts]
    dd=[100*(otc[i:i+21].min()/otc[i]-1) for i in starts]
    mr=metrics(red); ma_=metrics(anyon)
    out[f'MA{nr}']=dict(rebound_starts=len(starts),back_to_red_20d=len(back),otc_fwd20_median=round(float(np.median(fwd)),1),
        otc_fwd20_mean=round(float(np.mean(fwd)),1),otc_min20_median=round(float(np.median(dd)),1),
        ret_red=ar(red),ret_rebound=ar(reb),ret_off=ar(s==0),days_red=round(100*red.mean()),days_rebound=round(100*reb.mean()),
        red_only=dict(pre=mr['avg_pre'],cov=mr['coverage'],false=mr['false']),red_or_rebound=dict(pre=ma_['avg_pre'],cov=ma_['coverage'],false=ma_['false']),
        dates=[d[i] for i in starts])
    o=out[f'MA{nr}']; print(f"MA{nr}: rebound starts {o['rebound_starts']}, back to red within 20d {o['back_to_red_20d']}, OTC next20d median {o['otc_fwd20_median']}% mean {o['otc_fwd20_mean']}%, worst-in-20d median {o['otc_min20_median']}% | OTC ann: red {o['ret_red']} rebound {o['ret_rebound']} off {o['ret_off']} | days red {o['days_red']}% rebound {o['days_rebound']}% | red-only {o['red_only']} red+rebound {o['red_or_rebound']}")
print(out['MA20']['dates'])
json.dump(out,open('/tmp/nm/fz_light_rebound.json','w'),indent=1)
