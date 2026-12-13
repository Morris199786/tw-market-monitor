# Light-only evaluation (site rule: red when score>=65, stays red while >=60). Current vs +margin+vol, 2008-15, OTC drops >=10%.
import json, sys, numpy as np
sys.argv=[sys.argv[0],'/tmp/nm/_tmp.json','/tmp/nm/otc_drops10_0815.json']
exec(open('research/newmodel/fz_variants.py').read().split('W0=dict')[0])
W0=dict(speed=.35,foreign=.25,breadth=.2,price=.2)
WN={a:b*.7 for a,b in W0.items()}; WN['vol']=.15; WN['margin_up_in_fall']=.15
def red(sc,on=65,ex=60):
    st=np.zeros(len(sc),bool); a=False
    for i,s in enumerate(sc):
        a = s>=on or (a and s>=ex); st[i]=a
    return st
res={}
for name,w in (('current',W0),('margin_vol',WN)):
    sc=score(w,True); st=red(sc); eps=[]
    for e in EP:
        ii=[i for i,x in enumerate(d) if e['peak']<=x<=e['trough']]
        if not ii or e['peak']<d[20]: continue
        p=ii[0]; on_at_peak=bool(st[max(0,p-5):p+1].any())
        hit=next((i for i in ii if st[i]),None)
        eps.append(dict(peak=e['peak'],trough=e['trough'],drop=e['drop'],
            first_red=d[hit] if hit is not None else None,
            drop_at_red=round(100*(otc[hit]/e['peak_v']-1),1) if hit is not None else None,
            further=round(100*(e['trough_v']/otc[hit]-1),1) if hit is not None else None,
            red_at_peak=on_at_peak, red_days_pct=round(100*st[ii].mean())))
    starts=[i for i in range(1,len(d)) if st[i] and not st[i-1]]
    sig=[]
    for i in starts:
        fut=otc[i:i+31].min()/otc[i]-1
        sig.append(dict(date=d[i],days=int(next((k for k in range(i,len(d)) if not st[k]),len(d))-i),otc_next30_min=round(100*fut,1),false=bool(fut>-0.05)))
    res[name]=dict(episodes=eps,signals=sig,red_day_pct=round(100*st.mean(),1))
    print(name,'red days %',res[name]['red_day_pct'],'signals',len(sig),'false',sum(s['false'] for s in sig))
    for e in eps: print('  ',e)
    fy={}
    for s in sig:
        y=s['date'][:4]; fy.setdefault(y,[0,0]); fy[y][0]+=1; fy[y][1]+=s['false']
    print('  per year (signals,false):',fy)
    print('  false dates:',[s['date'] for s in sig if s['false']])
json.dump(res,open('/tmp/nm/fz_alarm_table.json','w'),indent=1,ensure_ascii=False)
