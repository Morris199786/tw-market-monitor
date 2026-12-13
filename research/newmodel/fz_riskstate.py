# FZ14 as a risk-state gauge (framework agreed with Morris 2026-12-13). Five checks per period, OTC index:
# 1 score buckets vs forward 40d return and P(>=10% drawdown within 40d); 2 decline coverage from -5% to trough (share >=52, drop-outs);
# 3 red density (red days in last 20) vs forward 40d; 4 steady-bull calm (avg score, share orange+, light changes/yr); 5 per-period consistency.
import json, numpy as np, sys
sys.argv=['x']
exec(open('research/newmodel/fz_red_confirm.py').read().split("V={}")[0])
FM={r['date']:r for r in json.load(open('data/history/monitor-funds-2008-2023.json'))+json.load(open('data/market_monitor.json'))['rows']}
mar=np.array([FM[x]['margin'] for x in d],float); mlight=np.array([FM[x].get('margin_light') for x in d])
pct=np.array([np.mean(mar[max(0,i-249):i+1]<=mar[i]) for i in range(len(d))])
pct20=np.array([B.get(x,{}).get('pct20',np.nan) if 'B' in dir() else np.nan for x in d])
br=comp('breadth')  # 100*(60-pct20)/45 clipped
weak=(tw<MA60)|(br>=100*(60-50)/45-1e-9)
HOT={'融資一年高位':pct>=0.9,'網站融資燈':np.isin(mlight,['yellow','red'])}
def variant(name):
    if name=='原版': return sc_of(None)
    if name=='速度確認4%': return sc_of(4)
    if name=='紅燈三項確認': 
        s=sc_of(None).copy(); ok=Pc&Fc&Bc; s[(~ok)&(s>=65)]=64.9; return s
    if name.startswith('融資過熱'):
        _,defn,x=name.split('|'); return sc_of(None)+np.where(HOT[defn]&weak,float(x),0)
fwd40=np.array([otc[min(len(d)-1,i+40)]/otc[i]-1 for i in range(len(d))])*100
fdd40=np.array([otc[i:i+41].min()/otc[i]-1 for i in range(len(d))])*100
# steady bull: OTC above rising MA60 and 60d return > +5%
otcma=np.array([otc[max(0,i-59):i+1].mean() for i in range(len(d))])
bull=(otc>otcma)&(np.r_[np.zeros(20),otcma[20:]-otcma[:-20]]>0)&(np.r_[np.zeros(60),otc[60:]/otc[:-60]-1]>0.05)
def lvl(s):
    red=np.zeros(len(s),bool); a=False
    for i in range(len(s)): a = s[i]>=65 or (a and s[i]>=60); red[i]=a
    return np.where(red,3,np.where(s>=52,2,np.where(s>=38,1,0)))
def evaluate(s,lo,hi):
    m=np.array([lo<=x<=hi for x in d]); m[-41:]=False; L=lvl(s); res={}
    for k,nm in enumerate(['綠','黃','橘','紅']):
        q=m&(L==k); res[nm]=dict(days=int(q.sum()),fwd40=round(float(fwd40[q].mean()),1) if q.any() else None,p_dd10=round(100*float((fdd40[q]<=-10).mean())) if q.any() else None,dd40=round(float(fdd40[q].mean()),1) if q.any() else None)
    rho=float(np.corrcoef(np.argsort(np.argsort(s[m])),np.argsort(np.argsort(-fdd40[m])))[0,1])
    red=L==3; dens=np.array([red[max(0,i-19):i+1].sum() for i in range(len(d))])
    dz={}
    for nm,(a,b) in {'0':(0,0),'1-5':(1,5),'6-10':(6,10),'11+':(11,99)}.items():
        q=m&(dens>=a)&(dens<=b); dz[nm]=dict(days=int(q.sum()),fwd40=round(float(fwd40[q].mean()),1) if q.any() else None,p_dd10=round(100*float((fdd40[q]<=-10).mean())) if q.any() else None)
    cov=[];drops=0;rows=[]
    for a,b in EP:
        if not lo<=d[a]<=hi: continue
        k=next((i for i in range(a,b+1) if otc[i]/otc[a]-1<=-0.05),None)
        if k is None: continue
        w=L[k:b+1]>=2; cov.append(100*w.mean()); do=int(((w[:-1])&(~w[1:])).sum()); drops+=do; rows.append((d[a],round(100*w.mean()),do))
    bq=m&bull
    ch=int((np.diff(L[m])!=0).sum()); yrs=m.sum()/245
    return dict(buckets=res,spearman_score_vs_dd=round(rho,2),density=dz,decline_cov=round(float(np.mean(cov))),dropouts=drops,declines=rows,
                bull_days=int(bq.sum()),bull_avg_score=round(float(s[bq].mean()),1),bull_orange_plus=round(100*float((L[bq]>=2).mean())),changes_per_year=round(ch/yrs,1))
VAR=['原版','速度確認4%','紅燈三項確認']+[f'融資過熱|{h}|{x}' for h in HOT for x in (5,10)]
out={}
for v in VAR:
    s=variant(v); out[v]={p:evaluate(s,*r) for p,r in PER.items()}
    for p,o in out[v].items():
        b=o['buckets']
        print(f"{v:18s} {p} | 未來40日櫃買 綠{b['綠']['fwd40']} 黃{b['黃']['fwd40']} 橘{b['橘']['fwd40']} 紅{b['紅']['fwd40']} | 跌10%機率 綠{b['綠']['p_dd10']} 黃{b['黃']['p_dd10']} 橘{b['橘']['p_dd10']} 紅{b['紅']['p_dd10']} | rho {o['spearman_score_vs_dd']} | 大跌警戒 {o['decline_cov']}% 中斷{o['dropouts']} | 紅密度 0:{o['density']['0']['p_dd10']} 1-5:{o['density']['1-5']['p_dd10']} 6-10:{o['density']['6-10']['p_dd10']} 11+:{o['density']['11+']['p_dd10']} | 多頭 分{o['bull_avg_score']} 橘+{o['bull_orange_plus']}% 換燈{o['changes_per_year']}/年")
json.dump(out,open('/tmp/nm/fz_riskstate.json','w'),ensure_ascii=False,indent=1)

# Weakness found: alert drops out mid-decline and lights change ~45 times a year. Test a score-internal fix:
# the score may rise at once but falls at most D points per day (slow decay). One parameter.
def decay(s,D):
    o=s.copy()
    for i in range(1,len(o)): o[i]=max(s[i],o[i-1]-D)
    return o
print('--- slow decay ---')
for base_name in ('原版','速度確認4%'):
    for D in (3,5,8,12):
        v=f'{base_name}+每日最多降{D}分'; s=decay(variant(base_name),D); out[v]={p:evaluate(s,*r) for p,r in PER.items()}
        for p,o in out[v].items():
            b=o['buckets']
            print(f"{v:18s} {p} | 未來40日櫃買 綠{b['綠']['fwd40']} 黃{b['黃']['fwd40']} 橘{b['橘']['fwd40']} 紅{b['紅']['fwd40']} | 跌10%機率 綠{b['綠']['p_dd10']} 黃{b['黃']['p_dd10']} 橘{b['橘']['p_dd10']} 紅{b['紅']['p_dd10']} | 大跌警戒 {o['decline_cov']}% 中斷{o['dropouts']} | 紅密度 0:{o['density']['0']['p_dd10']} 11+:{o['density']['11+']['p_dd10']} | 多頭 分{o['bull_avg_score']} 橘+{o['bull_orange_plus']}% 換燈{o['changes_per_year']}/年")
json.dump(out,open('/tmp/nm/fz_riskstate.json','w'),ensure_ascii=False,indent=1)
