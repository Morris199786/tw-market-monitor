# Goal (Morris, 2026-12-13): red = very alarmed, few false reds; orange (score>=52) = early de-risk tier.
# Red start is TRUE if OTC goes on to be >=10% below its 60-day high (as of the red day) within the next 40 trading days.
# Large declines = OTC 10% zigzag declines; check red/orange caught before trough and the drop at first red/orange.
import json, numpy as np, sys, itertools
sys.argv=['x']
exec(open('research/newmodel/fz_fix.py').read().split("V={'現行'")[0])
def sc_of(gate=None):
    w=dict(W0)
    if gate:
        g=np.minimum(1,np.maximum(tw20,otc20)/gate); EXTRA['speed_g']=comp('speed')*g; w['speed_g']=w.pop('speed')
    return score2(w)
Pc=np.maximum(tw20,otc20)>=4                     # price: TAIEX or OTC >=4% below 20-day high
Fc=comp('foreign')>0                             # foreign: >=2 warning days in last 5 (site's foreign light)
Bc=comp('breadth')>=100*(60-50)/45-1e-9          # breadth: under 50% of stocks above their 20-day MA
def lights(s, k=0):
    conf=Pc.astype(int)+Fc.astype(int)+Bc.astype(int)
    red=np.zeros(len(s),bool); a=False
    for i in range(len(s)):
        trig = s[i]>=65 and conf[i]>=k
        a = trig or (a and s[i]>=60); red[i]=a
    orange=(s>=52)|red
    return red, orange
hi60=np.array([otc[max(0,i-59):i+1].max() for i in range(len(d))])
def judge(red, orange, lo, hi):
    inp=np.array([lo<=x<=hi for x in d]); yrs=inp.sum()/245
    st=[i for i in range(1,len(d)) if inp[i] and red[i] and not red[i-1]]
    tru=[i for i in st if otc[i:i+41].min()/hi60[i]-1<=-0.10]
    big=[(a,b) for a,b in EP if lo<=d[a]<=hi]
    rc=[];oc=[]
    for a,b in big:
        h=next((i for i in range(a,b+1) if red[i]),None); rc.append(100*(otc[h]/otc[a]-1) if h is not None else None)
        h=next((i for i in range(a,b+1) if orange[i]),None); oc.append(100*(otc[h]/otc[a]-1) if h is not None else None)
    ost=[i for i in range(1,len(d)) if inp[i] and orange[i] and not orange[i-1]]
    return dict(red_n=len(st),red_true=len(tru),red_prec=round(100*len(tru)/max(1,len(st))),red_false_py=round((len(st)-len(tru))/yrs,1),
        big=len(big),red_missed=sum(x is None for x in rc),red_drop=round(float(np.mean([x for x in rc if x is not None])),1),
        orange_missed=sum(x is None for x in oc),orange_drop=round(float(np.mean([x for x in oc if x is not None])),1),orange_starts_py=round(len(ost)/yrs,1),
        red_days=round(100*red[inp].mean()),orange_days=round(100*orange[inp].mean()),
        red_dates=[(d[i], i in tru) for i in st])
V={}
for gate,k in itertools.product((None,4),(0,1,2,3)):
    V[f"{'速度確認4%' if gate else '現行分數'} 紅燈需{k}項確認"]=(sc_of(gate),k)
out={}
for n,(s,k) in V.items():
    R,O=lights(s,k); out[n]={p:judge(R,O,*r) for p,r in PER.items()}
    print(f"{n:20s}",' || '.join(f"{p}: 紅{o['red_n']:2d}次 準{o['red_prec']:3d}% 誤{o['red_false_py']}/年 大跌{o['big']}漏{o['red_missed']} 已跌{o['red_drop']:5.1f} | 橘 漏{o['orange_missed']} 已跌{o['orange_drop']:5.1f} {o['orange_starts_py']}次/年" for p,o in out[n].items()))
json.dump(out,open('/tmp/nm/fz_red_confirm.json','w'),ensure_ascii=False,indent=1)
