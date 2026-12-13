# Evaluate FZ14 component variants on 2008-15 for: (1) OTC drop before first alarm in each >=15% episode,
# (2) false alarms (alarm starts with OTC not falling a further 5% within 30 trading days), (3) TAIEX timing pass test.
import json, sys, numpy as np
F=json.load(open('/tmp/nm/feat_0815.json')); J=json.load(open('/tmp/nm/fz_0815.json'))
EP=json.load(open(sys.argv[2] if len(sys.argv)>2 else '/tmp/nm/otc_drops_0815.json'))['episodes']
B={r['date']:r for r in json.load(open('data/history/monitor-breadth-2008-2023.json'))['all'] if r['date']<='2015-12-31'}
d=sorted(F); otc=np.array([B[x]['index_tpex'] for x in d]); tw=np.array([F[x]['index'] for x in d])
fr=np.array([F[x]['foreign_raw'] for x in d])
def z5s():
    s5=np.array([fr[max(0,i-4):i+1].sum() for i in range(len(d))]); z=np.full(len(d),np.nan)
    for i in range(65,len(d)):
        p=s5[i-60:i]; sd=p.std()
        if sd>0: z[i]=(s5[i]-p.mean())/sd
    return z
Z=z5s()
FIRST=d[20]
WARN=np.array([F[x].get('warn5',0) for x in d]); SEQ=np.array([4 if WARN[max(0,i-10):i].max(initial=0)>=3 and F[d[i]].get('drop5',0)>=12 else 0 for i in range(len(d))])
def score(w, bonus=True):
    base=np.array([sum(w[k]*F[x]['c'][k] for k in w) for x in d])
    sc=np.zeros(len(d))
    for i in range(len(d)):
        mem=min(6,sum(base[max(0,i-10):i]>=42))*2
        sc[i]=base[i]+mem+(3 if bonus and np.isfinite(Z[i]) and Z[i]<=-2 else 0)+(SEQ[i] if bonus else 0)
    return sc
def alarms(sc,on=65,off=50,days=2):
    st=np.zeros(len(d),bool); a=False; g=0
    for i in range(len(d)):
        if sc[i]>=on: a=True; g=0
        elif a:
            g=g+1 if sc[i]<off else 0
            if g>=days: a=False
        st[i]=a
    return st
def evaluate(sc,on=65):
    st=alarms(sc,on); res={}
    pre=[]; names=[]
    for e in EP:
        if e['peak']<FIRST: continue  # score not available yet
        idx=[i for i,x in enumerate(d) if e['peak']<=x<=e['trough']]
        hit=next((i for i in idx if st[i]),None)
        names.append(e['peak']); pre.append(round(100*(otc[hit]/e['peak_v']-1),1) if hit is not None else round(e['drop'],1))
    starts=[i for i in range(1,len(d)) if st[i] and not st[i-1]]
    fa=sum(1 for i in starts if otc[i:i+31].min()/otc[i]-1>-0.05)
    days_on=st.mean()*100
    return dict(episodes=names,pre_drop=pre,avg_pre=round(np.mean(pre),1),worst_pre=min(pre),n_alarm=len(starts),false=fa,pct_days_on=round(days_on,1))
W0=dict(speed=.35,foreign=.25,breadth=.2,price=.2)
chk=np.array([J[x]['score'] if J.get(x) and J[x]['score'] is not None else np.nan for x in d]); s0=score(W0)
m=np.isfinite(chk); print('replication max abs diff (no sequence term):',np.nanmax(abs(s0[m]-chk[m])).round(2),'mean',np.nanmean(abs(s0[m]-chk[m])).round(2))
V={'current':(W0,True)}
for k in W0:
    w={a:b for a,b in W0.items() if a!=k}; t=sum(w.values()); V['drop_'+k]=({a:b/t for a,b in w.items()}, k!='foreign')
V['drop_foreign_and_bonus']=V.pop('drop_foreign')
for c in ['sox_dd60','sox_r5','trend60','trend200','vol','margin_up_in_fall','margin_drop','ad10','pct60']:
    w={a:b*.8 for a,b in W0.items()}; w[c]=.2; V['add_'+c]=(w,True)
w={a:b*.7 for a,b in W0.items()}; w['vol']=.15; w['margin_up_in_fall']=.15; V['add_vol+margin_up']=(w,True)
out={}
for name,(w,bon) in V.items():
    sc=score(w,bon); r={on:evaluate(sc,on) for on in (60,65,70)}
    out[name]=dict(weights=w,bonus=bon,res=r)
    print(f"{name:24s}", ' | '.join(f"on{on}: pre {r[on]['avg_pre']:5.1f} worst {r[on]['worst_pre']:5.1f} alarms {r[on]['n_alarm']:2d} false {r[on]['false']:2d} on% {r[on]['pct_days_on']:4.1f}" for on in (60,65,70)))
json.dump(out,open(sys.argv[1],'w'),indent=1)
# Threshold-free comparison: scan alarm thresholds, then compare variants at the same false-alarm budget.
fr_out={}
for name,(w,bon) in V.items():
    sc=score(w,bon); pts=[]
    for on in np.arange(45,90.1,2.5):
        e=evaluate(sc,on); pts.append(dict(on=float(on),**e))
    fr_out[name]=pts
    row=[]
    for bud in (8,12,16,20):
        ok=[p for p in pts if p['false']<=bud]
        b=max(ok,key=lambda p:p['avg_pre']) if ok else None
        row.append(f"F<={bud}: {b['avg_pre']:5.1f}@{b['on']:.0f} worst {b['worst_pre']:5.1f}" if b else f"F<={bud}: -")
    print(f"{name:24s}",' | '.join(row))
json.dump(fr_out,open(sys.argv[1].replace('.json','_frontier.json'),'w'),indent=1)
