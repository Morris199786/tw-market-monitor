# Light/score-only comparison: current FZ14 vs +below-MA60 15%, site light rule (red >=65, stays while >=60). 2008-24.
import json, numpy as np, sys
sys.argv=['x']
exec(open('research/newmodel/fz_redesign.py').read().split("if __name__")[0])
S={'現行':score2(W0),'季線下15%':score2(addb(W0,.15))}
out={}
for n,s in S.items():
    L=light(s); out[n]={}
    for p,(lo,hi) in PER.items():
        inp=np.array([lo<=x<=hi for x in d]); yrs=inp.sum()/245; rows=[]
        for a,b in EP:
            if not lo<=d[a]<=hi: continue
            hit=next((i for i in range(a,b+1) if L[i]),None)
            rows.append(dict(peak=d[a],trough=d[b],drop=round(100*(otc[b]/otc[a]-1),1),first=d[hit] if hit is not None else None,
                drop_at=round(100*(otc[hit]/otc[a]-1),1) if hit is not None else None,cov=round(100*L[a:b+1].mean()),maxscore=round(float(s[a:b+1].max()),1)))
        starts=[i for i in range(1,len(d)) if inp[i] and L[i] and not L[i-1]]
        fa=[d[i] for i in starts if otc[i:i+31].min()/otc[i]-1>-0.05]
        hits=[r['drop_at'] for r in rows if r['drop_at'] is not None]
        out[n][p]=dict(avg_drop_at=round(float(np.mean(hits)),1),cov=round(float(np.mean([r['cov'] for r in rows]))),missed=sum(r['first'] is None for r in rows),
            false=len(fa),false_per_year=round(len(fa)/yrs,1),lit_days=round(100*L[inp].mean()),otc_lit=ar(L&inp),otc_unlit=ar(~L&inp),episodes=rows)
        o=out[n][p]; print(n,p,'events',len(rows),'drop at red',o['avg_drop_at'],'cov',o['cov'],'missed',o['missed'],'false',o['false'],f"({o['false_per_year']}/yr)",'lit',o['lit_days'],'OTC lit/unlit',o['otc_lit'],o['otc_unlit'])
    # 2020 V rebound and 2022 bear: daily lit counts
    for lab,(lo,hi) in {'2020/3/19-5/31 rebound':('2020-03-19','2020-05-31'),'2022 bear 1/1-10/31':('2022-01-01','2022-10-31')}.items():
        ii=[i for i,x in enumerate(d) if lo<=x<=hi]; off=next((d[i] for i in ii if not L[i]),None)
        print('  ',lab,'lit days',int(L[ii].sum()),'/',len(ii),'first unlit',off,'score at 4/30' if '2020' in lab else '',round(float(s[d.index('2020-04-30')]),1) if '2020' in lab else '')
json.dump(out,open('/tmp/nm/fz_b60_light.json','w'),ensure_ascii=False,indent=1)
