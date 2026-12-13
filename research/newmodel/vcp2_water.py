import numpy as np, json
z=np.load('/tmp/nm/val_fix.npz',allow_pickle=True); d=[str(x) for x in z['dates']]; idx=z['index'].astype(float); fz=z['fz14'].astype(float)
i0=d.index('2019-01-02'); i1=len(d)-1
# VCP2 margin target (engine.mjs risk): defense >=70 -> 25%, release 3 days <50, normal 100%+100%*clip((55-s)/20), +25pp/day max
w=1.0; act=False; good=0; E=np.full(len(d),np.nan); DEF=np.zeros(len(d),bool)
for i in range(i0-60,i1+1):
    s=fz[i]
    if s>=70: act=True; good=0
    elif act:
        good=good+1 if s<50 else 0
        if good>=3: act=False
    g=0.25 if act else 1+max(0,min(1,(55-s)/20)); w=min(g,w+0.25); E[i]=w; DEF[i]=act
# exposure used on day i = target from signal day i-1 (next-open execution); index daily return
r=idx[1:]/idx[:-1]-1
def run(e_fn, rate=0.0625):
    nav=[1.0]
    for i in range(i0,i1+1):
        e=e_fn(i-1); lev=max(e-1,0)
        nav.append(nav[-1]*(1+e*r[i-1]-lev*rate/245))
    nav=np.array(nav); ny=(len(nav)-1)/245
    return nav, (nav[-1])**(1/ny)-1, (nav/np.maximum.accumulate(nav)-1).min()
res={}
for name,f in [('VCP2水位',lambda i:E[i]),('固定100%',lambda i:1.0),('固定150%',lambda i:1.5),('VCP2平均水位固定',None)]:
    if f is None:
        m=float(np.nanmean(E[i0-1:i1])); f=lambda i,m=m:m; name=f'固定{round(m*100)}%(VCP2平均)'
    nav,c,mdd=run(f); res[name]=dict(cagr=round(c*100,1),mdd=round(mdd*100,1))
    yrs={}
    for y in range(2019,2025):
        ii=[k for k in range(i0,i1+1) if d[k][:4]==str(y)]; a=ii[0]-i0; b=ii[-1]-i0+1
        yrs[y]=round((nav[b]/nav[a]-1)*100,1)
    res[name]['years']=yrs
print(json.dumps(res,ensure_ascii=False))
# episodes: index drawdowns >=10%
pk=i0; eps=[]; i=i0
peak=idx[i0]; pki=i0; inDD=False
while i<=i1:
    if idx[i]>peak: 
        if inDD:
            pass
        peak=idx[i]; pki=i
    dd=idx[i]/peak-1
    if dd<=-0.10:
        # find trough until recovery to peak
        j=i; tr=i
        while j<=i1 and idx[j]<peak:
            if idx[j]<idx[tr]: tr=j
            j+=1
        eps.append((pki,tr,j if j<=i1 else None)); i=j; peak=idx[min(j,i1)]; pki=min(j,i1); continue
    i+=1
out=[]
for pki,tr,rec in eps:
    # defense trigger date in window
    dfi=next((k for k in range(pki,tr+1) if DEF[k]),None)
    e_pk=E[pki]; e_min=float(np.nanmin(E[pki:tr+1]))
    # after trough: first day exposure back >=1.0
    back=next((k for k in range(tr,i1+1) if E[k]>=1.0),None)
    o=dict(peak=d[pki],trough=d[tr],recover=d[rec] if rec else None,idx_drop=round((idx[tr]/idx[pki]-1)*100,1),
           E_at_peak=round(e_pk*100),defense_on=d[dfi] if dfi is not None else None,
           idx_drop_when_defense=round((idx[dfi]/idx[pki]-1)*100,1) if dfi is not None else None,
           E_min=round(e_min*100), avgE_down=round(float(np.mean(E[pki:tr]))*100),
           back_to_100=d[back] if back else None, days_trough_to_100=(back-tr) if back else None,
           idx_rebound_missed=round((idx[back]/idx[tr]-1)*100,1) if back else None,
           avgE_rebound_60d=round(float(np.mean(E[tr:min(tr+60,i1)]))*100), idx_rebound_60d=round((idx[min(tr+60,i1)]/idx[tr]-1)*100,1))
    out.append(o); print(o)
# false alarms: defense episodes where index did not fall >=5% within next 40 days
starts=[k for k in range(i0+1,i1+1) if DEF[k] and not DEF[k-1]]
fa=[]
for k in starts:
    end=next((j for j in range(k,i1+1) if not DEF[j]),i1)
    fw=idx[k:min(k+40,i1)+1]; fa.append(dict(on=d[k],off=d[end],days=end-k,idx_during=round((idx[end]/idx[k]-1)*100,1),idx_min_next40=round((fw.min()/idx[k]-1)*100,1),idx_max_next40=round((fw.max()/idx[k]-1)*100,1)))
for x in fa: print('DEF',x)
json.dump(dict(timing=res,episodes=out,defense=fa,avgE=float(np.nanmean(E[i0:i1]))),open('/tmp/nm/vcp2_water.json','w'),ensure_ascii=False,indent=1)
