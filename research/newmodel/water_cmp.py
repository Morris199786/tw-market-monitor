import numpy as np, json
z=np.load('/tmp/nm/val_fix.npz',allow_pickle=True); d=[str(x) for x in z['dates']]; idx=z['index'].astype(float); fz=z['fz14'].astype(float)
i0=d.index('2019-01-02'); i1=len(d)-1; r=idx[1:]/idx[:-1]-1
ma20=np.array([idx[max(0,k-19):k+1].mean() for k in range(len(idx))])
def vcp2_series():
    w=1.0; act=False; good=0; E={}
    for i in range(i0-60,i1+1):
        s=fz[i]
        if s>=70: act=True; good=0
        elif act:
            good=good+1 if s<50 else 0
            if good>=3: act=False
        g=0.25 if act else 1+max(0,min(1,(55-s)/20)); w=min(g,w+0.25); E[i]=w
    return lambda i,nav=None,st=None:E[i]
def wmap(s):
    if s<=35: return 2.5
    if s<55: return 2.5+(0.8-2.5)*(s-35)/20
    if s<70: return 0.3
    return 0.0
def run(kind, rate=0.0625, const=1.0):
    nav=1.0; navs=[1.0]; E_prev=1.0; dfs=False; good=0; peak=1.0; guard=False; calm=0; Es=[]
    VE=vcp2_series()
    for i in range(i0,i1+1):
        sig=i-1
        if kind=='vcp2': e=VE(sig)
        elif kind=='fixed': e=const
        else:
            s=fz[sig]; sm=float(np.mean(fz[sig-4:sig+1]))
            if s>=70: dfs=True; good=0
            elif dfs:
                ok=s<60 or idx[sig]>ma20[sig]; good=good+1 if ok else 0
                if good>=2: dfs=False
            raw=0.0 if dfs else wmap(sm); raw=min(raw,1.75)
            if kind=='v2' and guard: raw=min(raw,0.5)
            e=raw if raw<=E_prev else min(raw,E_prev+0.25); E_prev=e
        Es.append(e)
        nav*=1+e*r[i-1]-max(e-1,0)*rate/245; navs.append(nav)
        if kind=='v2':
            peak=max(peak,nav)
            if not guard and nav<peak*0.85: guard=True; calm=0
            elif guard:
                ok=fz[i]<60 or idx[i]>ma20[i]; calm=calm+1 if ok else 0
                if calm>=2: guard=False; peak=nav
    navs=np.array(navs); Es=np.array(Es); ny=(len(navs)-1)/245
    yrs={y:round((navs[[k for k in range(len(Es)) if d[i0+k][:4]==str(y)][-1]+1]/navs[[k for k in range(len(Es)) if d[i0+k][:4]==str(y)][0]]-1)*100,1) for y in range(2019,2025)}
    return dict(cagr=round((navs[-1]**(1/ny)-1)*100,1),mdd=round(((navs/np.maximum.accumulate(navs))-1).min()*100,1),avgE=round(Es.mean()*100),years=yrs), Es
out={}; ES={}
for k,kw in [('VCP2水位',dict(kind='vcp2')),('新版v2水位',dict(kind='v2')),('v2水位(不含回撤保護)',dict(kind='v2nog')),('固定100%',dict(kind='fixed',const=1.0))]:
    out[k],ES[k]=run(**kw)
for k in ('VCP2水位','新版v2水位'):
    m=out[k]['avgE']/100; out[f'固定{out[k]["avgE"]}%(={k}平均)'],_=run('fixed',const=m)
for k,v in out.items(): print(k,v)
# episodes
eps=[('2020 疫情','2020-01-14','2020-03-19'),('2021/5 本土疫情','2021-04-27','2021-05-17'),('2022 空頭','2022-01-04','2022-10-25'),('2024/8 崩跌','2024-07-11','2024-08-05')]
res={}
for name,a,b in eps:
    pa,pb=d.index(a),d.index(b)
    row={}
    for k in ('VCP2水位','新版v2水位'):
        E=ES[k]; ka,kb=pa-i0,pb-i0
        down=float(np.prod(1+E[ka+1:kb+1]*r[pa:pb])-1)
        back=next((t for t in range(kb,len(E)) if E[t]>=1.0),None)
        reb60=float(np.prod(1+E[kb+1:kb+61]*r[pb:pb+60])-1)
        row[k]=dict(avgE_down=round(E[ka:kb+1].mean()*100),E_peak=round(E[ka]*100),loss_down=round(down*100,1),days_to_100=(back-kb) if back is not None else None,
                    rebound60=round(reb60*100,1))
    row['大盤']=dict(down=round((idx[pb]/idx[pa]-1)*100,1),rebound60=round((idx[pb+60]/idx[pb]-1)*100,1))
    res[name]=row; print(name,row)
# 2023 detail
for k in ('VCP2水位','新版v2水位'):
    E=ES[k]; m=[t for t in range(len(E)) if d[i0+t][:4]=='2023']; print(k,'2023 avgE',round(E[m].mean()*100),'share<=50%',round((E[m]<=0.5).mean()*100))
json.dump(dict(summary=out,episodes=res),open('/tmp/nm/water_cmp.json','w'),ensure_ascii=False,indent=1)
