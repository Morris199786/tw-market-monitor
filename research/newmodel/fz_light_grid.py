# Light-only grid on 2008-15. Score = current FZ14 base score (unchanged). Light ON when score>=ON and confirm-filter true
# (or score>=65 always, so the current light is a subset); OFF when score<60 and (optional) TAIEX back above MA-N.
# Metrics vs 11 OTC >=10% drops: avg OTC drop at first red, avg share of drop days red, false alarms (no further 5% OTC fall in 30d),
# red days outside drops.
import json, sys, itertools, numpy as np
sys.argv=[sys.argv[0],'/tmp/nm/_tmp.json','/tmp/nm/otc_drops10_0815.json']
exec(open('research/newmodel/fz_variants.py').read().split('W0=dict')[0])
W0=dict(speed=.35,foreign=.25,breadth=.2,price=.2); sc=score(W0,True)
C=lambda k: np.array([F[x]['c'][k] for x in d])
vol,mar=C('vol'),C('margin_up_in_fall')
ma=lambda n: np.array([tw[max(0,i-n+1):i+1].mean() for i in range(len(d))])
MA20,MA60=ma(20),ma(60)
FILT={'none':np.ones(len(d),bool),'vol>=20':vol>=20,'margin>=20':mar>=20,'vol|margin>=20':(vol>=20)|(mar>=20),'TAIEX<MA20':tw<MA20}
EXIT={'score<60':None,'score<60&TAIEX>MA20':MA20,'score<60&TAIEX>MA60':MA60}
eps=[e for e in EP if e['peak']>=d[20]]
in_ep=np.zeros(len(d),bool)
EPI=[]
for e in eps:
    ii=[i for i,x in enumerate(d) if e['peak']<=x<=e['trough']]; EPI.append((e,ii)); in_ep[ii]=True
def light(on,f,ex):
    st=np.zeros(len(d),bool); a=False
    for i in range(len(d)):
        trig = sc[i]>=65 or (sc[i]>=on and FILT[f][i])
        if trig: a=True
        elif a:
            off = sc[i]<60 and (EXIT[ex] is None or tw[i]>EXIT[ex][i])
            if off: a=False
        st[i]=a
    return st
def metrics(st):
    pre=[];cov=[]
    for e,ii in EPI:
        hit=next((i for i in ii if st[i]),None)
        pre.append(100*(otc[hit]/e['peak_v']-1) if hit is not None else e['drop']); cov.append(100*st[ii].mean())
    starts=[i for i in range(1,len(d)) if st[i] and not st[i-1]]
    fa=sum(1 for i in starts if otc[i:i+31].min()/otc[i]-1>-0.05)
    return dict(avg_pre=round(np.mean(pre),1),worst_pre=round(min(pre),1),coverage=round(np.mean(cov)),false=fa,n=len(starts),
                red_out=round(100*(st&~in_ep).sum()/(~in_ep).sum(),1),pre=[round(x,1) for x in pre],cov=[round(x) for x in cov])
base=metrics(light(65,'none','score<60')); print('current',base)
rows=[]
for on,f,ex in itertools.product((50,55,60,65),FILT,EXIT):
    if on==65 and f!='none': continue
    m=metrics(light(on,f,ex)); m.update(on=on,filter=f,exit=ex)
    m['all_better']=bool(m['avg_pre']>base['avg_pre'] and m['coverage']>base['coverage'] and m['false']<base['false'])
    rows.append(m)
print('combos tried:',len(rows))
for r in sorted(rows,key=lambda r:(-r['all_better'],r['false'])):
    print(f"{'*' if r['all_better'] else ' '} on{r['on']} {r['filter']:15s} {r['exit']:20s} pre {r['avg_pre']:5.1f} worst {r['worst_pre']:5.1f} cov {r['coverage']:3d}% false {r['false']:2d}/{r['n']:2d} red_outside {r['red_out']:4.1f}%")
json.dump(dict(current=base,rows=rows),open('/tmp/nm/fz_light_grid.json','w'),indent=1)
# Cost of staying red: OTC return earned on red days vs non-red days (next-day returns, annualised), and per-year red-days share
r1=np.r_[otc[1:]/otc[:-1]-1,0]
print('--- OTC return while red vs not red (next-day, annualised %) ---')
cost={}
for lab,(on,f,ex) in {'current':(65,'none','score<60'),'exit MA20':(65,'none','score<60&TAIEX>MA20'),'exit MA60':(65,'none','score<60&TAIEX>MA60'),'on60 vol exit MA60':(60,'vol>=20','score<60&TAIEX>MA60')}.items():
    st=light(on,f,ex)
    ar=lambda m: round(((1+r1[m]).prod()**(245/max(1,m.sum()))-1)*100,1)
    yr={y:round(100*st[[x[:4]==y for x in d]].mean()) for y in sorted(set(x[:4] for x in d))}
    cost[lab]=dict(red=ar(st),notred=ar(~st),red_pct=round(100*st.mean()),by_year=yr)
    print(f"{lab:20s} red {cost[lab]['red']:6.1f}%/yr  not red {cost[lab]['notred']:6.1f}%/yr  red days {cost[lab]['red_pct']}%  by year {yr}")
json.dump(cost,open('/tmp/nm/fz_light_cost.json','w'),indent=1)
print('--- neighbours: on65, exit score<X & TAIEX>MA-N ---')
nb=[]
for X,N in itertools.product((55,60),(10,20,40,60,120)):
    M=ma(N); st=np.zeros(len(d),bool); a=False
    for i in range(len(d)):
        if sc[i]>=65: a=True
        elif a and sc[i]<X and tw[i]>M[i]: a=False
        st[i]=a
    m=metrics(st); ar=lambda k: round(((1+r1[k]).prod()**(245/max(1,k.sum()))-1)*100,1)
    m.update(X=X,N=N,red_ret=ar(st),notred_ret=ar(~st),red_pct=round(100*st.mean())); nb.append(m)
    print(f"exit<{X} MA{N:<3d} pre {m['avg_pre']:5.1f} cov {m['coverage']:3d}% false {m['false']:2d}/{m['n']:2d} red days {m['red_pct']}% red {m['red_ret']:6.1f}%/yr notred {m['notred_ret']:5.1f}%/yr")
json.dump(nb,open('/tmp/nm/fz_light_neighbours.json','w'),indent=1)
