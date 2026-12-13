# OTC (TPEx) index drops >=15% in 2008-2015, zigzag with 15% reversal threshold; plus fastest 40-day leg.
import json, numpy as np, sys
B=[r for r in json.load(open('data/history/monitor-breadth-2008-2023.json'))['all'] if r['date']<='2015-12-31' and r.get('index_tpex')]
d=[r['date'] for r in B]; x=np.array([r['index_tpex'] for r in B],float); n=len(x)
TH=float(sys.argv[2]) if len(sys.argv)>2 else 0.15
# zigzag
pts=[]; mode=None; pi=ti=0
for i in range(n):
    if mode in (None,'up'):
        if x[i]>x[pi]: pi=i
        if x[i]<=x[pi]*(1-TH): pts.append(('P',pi)); mode='down'; ti=i
    else:
        if x[i]<x[ti]: ti=i
        if x[i]>=x[ti]*(1+TH): pts.append(('T',ti)); mode='up'; pi=i
if mode=='down': pts.append(('T',ti))
eps=[]
for k in range(0,len(pts)-1):
    if pts[k][0]=='P' and pts[k+1][0]=='T':
        p,t=pts[k][1],pts[k+1][1]
        # fastest 40-trading-day drop inside the episode
        best=(0,p,p)
        for a in range(p,t+1):
            for b in range(a,min(t,a+40)+1):
                dd=x[b]/x[a]-1
                if dd<best[0]: best=(dd,a,b)
        nxt=lambda m: round(100*(x[min(n-1,t+m)]/x[t]-1),1)
        eps.append(dict(peak=d[p],trough=d[t],peak_v=x[p],trough_v=x[t],drop=round(100*(x[t]/x[p]-1),1),days=t-p,
            fast40_drop=round(100*best[0],1),fast40_from=d[best[1]],fast40_to=d[best[2]],fast40_days=best[2]-best[1],
            reb20=nxt(20),reb60=nxt(60),reb120=nxt(120),sharp=bool(t-p<=45)))
for e in eps: print(e)
json.dump(dict(rule=f'zigzag {TH:.0%} (P->T drop, ended by same-size rebound); sharp = peak-to-trough <=45 trading days; fast40 = worst drop within any 40-trading-day window of the episode; reb = OTC gain N trading days after trough',first_date=d[0],episodes=eps),open(sys.argv[1],'w'),ensure_ascii=False,indent=1)
