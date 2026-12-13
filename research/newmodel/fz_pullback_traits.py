# Which traits, at the day OTC first falls 5% below its 60-day high, separate pullbacks that extend to -10% (large)
# from those that don't (ordinary)? Discover on 2008-15, check the same direction on 2016-24 (AUC per trait).
import json, numpy as np, sys
sys.argv=['x']
exec(open('research/newmodel/fz_riskstate.py').read().split("VAR=['原版'")[0])
s0=variant('原版')
fr=np.array([F[x]['foreign_raw'] for x in d]); f20=np.array([fr[max(0,i-19):i+1].sum() for i in range(len(d))])
vol=np.array([np.std(np.diff(np.log(otc[max(0,i-20):i+1])))*np.sqrt(245)*100 for i in range(len(d))])
ma60s=np.r_[np.zeros(20),MA60[20:]/MA60[:-20]-1]*100
m20=np.r_[np.zeros(20),mar[20:]/mar[:-20]-1]*100
tw20r=np.r_[np.zeros(20),tw[20:]/tw[:-20]-1]*100
sox=comp('sox_dd60')
BR={x:r for r in json.load(open('data/history/monitor-breadth-2008-2023.json'))['all']+json.load(open('data/market_breadth.json'))['series']['all'] for x in [r['date']]}
p20=np.array([BR[x]['pct20'] for x in d]); p60=np.array([BR[x]['pct60'] for x in d])
hi=np.array([otc[max(0,i-59):i+1].max() for i in range(len(d))]); hidx=[max(range(max(0,i-59),i+1),key=lambda j:otc[j]) for i in range(len(d))]
hi20=np.array([otc[max(0,i-19):i+1].max() for i in range(len(d))])
events=[]; armed=True
for i in range(60,len(d)-41):
    if otc[i]>=hi20[i]: armed=True
    if armed and otc[i]/hi20[i]-1<=-0.04:
        armed=False
        fut=otc[i:i+41].min()/otc[i]-1; big=bool(fut<=-0.05)
        days=i-max(range(max(0,i-19),i+1),key=lambda j:otc[j])
        events.append(dict(date=d[i],big=big,maxdd=round(100*fut,1),
            速度天數=days,外資警示=comp('foreign')[i],外資20日=f20[i],外資Z=Z[i] if np.isfinite(Z[i]) else 0,
            廣度20=p20[i],廣度60=p60[i],加權距季線=100*(tw[i]/MA60[i]-1),季線斜率=ma60s[i],加權20日=tw20r[i],
            融資一年位置=pct[i]*100,融資20日=m20[i],融資減加權=m20[i]-tw20r[i],波動=vol[i],費半=sox[i],分數=s0[i]))
feats=[k for k in events[0] if k not in ('date','big','maxdd')]
def auc(xs,ys):  # P(big value > ordinary value)
    a=[x for x,y in zip(xs,ys) if y]; b=[x for x,y in zip(xs,ys) if not y]
    if not a or not b: return None
    return round(np.mean([(u>v)+0.5*(u==v) for u in a for v in b]),2)
res={}
for lab,(lo,hi_) in {'2008-15':('2008','2015-12-31'),'2016-24':('2016','2024-12-31')}.items():
    E=[e for e in events if lo<=e['date']<=hi_]
    print(f"== {lab}: {len(E)} pullbacks (OTC -4% from 20d high), {sum(e['big'] for e in E)} fell a further 5% within 40d")
    res[lab]={}
    for k in feats:
        a=[e[k] for e in E if e['big']]; b=[e[k] for e in E if not e['big']]
        res[lab][k]=dict(big_med=round(float(np.median(a)),1),ord_med=round(float(np.median(b)),1),auc=auc([e[k] for e in E],[e['big'] for e in E]))
for k in feats:
    x,y=res['2008-15'][k],res['2016-24'][k]
    print(f"{k:8s} 2008-15 大{x['big_med']:7.1f} 普{x['ord_med']:7.1f} AUC {x['auc']} | 2016-24 大{y['big_med']:7.1f} 普{y['ord_med']:7.1f} AUC {y['auc']}")
json.dump(dict(events=events,traits=res),open('/tmp/nm/fz_pullback_traits.json','w'),ensure_ascii=False,indent=1,default=float)
