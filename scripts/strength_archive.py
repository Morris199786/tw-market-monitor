"""Single-file strength signal archive; historical reconstruction and live snapshots."""
import json, math
from pathlib import Path
ROOT=Path(__file__).resolve().parents[1]
DEST=ROOT/'data/history/strength_signals.json'
def read(p): return json.loads(p.read_text(encoding='utf-8'))
def load():
    return read(DEST) if DEST.exists() else {'schema':1,'model':'G1_V30','parameters':{'returns_days':[5,10,20],'momentum_weights':[.25,.35,.40],'momentum_rank_weight':.7,'volume_rank_weight':.3,'max_distance_from_high':.10},'backtest':{},'live':{}}
def save(a):
    DEST.parent.mkdir(parents=True,exist_ok=True)
    tmp=DEST.with_suffix('.tmp')
    tmp.write_text(json.dumps(a,ensure_ascii=False,separators=(',',':'),allow_nan=False)+'\n',encoding='utf-8')
    tmp.replace(DEST)
def live(data):
    a=load(); day=data['as_of_date']; m=data['strength_model']
    if m['as_of_date']!=day or m['model']!='G1_V30' or not m['valid']: raise ValueError('Invalid strength snapshot')
    heat=read(ROOT/'data/sectors.json')
    ids=sorted({str(s['ticker']) for g in heat['sectors'] for s in g['stocks']})
    picks=[]
    for k in ids:
        s=data['stocks'].get(k,{})
        x=s.get('strength') or {}
        if x.get('eligible') is not True: continue
        v=s['returns_by_period']
        if not all(len(v[str(p)])==p and all(isinstance(z,(int,float)) and math.isfinite(z) for z in v[str(p)]) for p in (5,10,20)): continue
        picks.append({'ticker':k,'name':s['name'],'score':x['score'],'returns_pct':[v[str(p)][-1] for p in (5,10,20)],'gap_pct':(100+v['20'][-1])/(100+max(0,*v['20']))*100-100,'volume_ratio':x['volume_ratio']})
    picks.sort(key=lambda x:(-x['score'],x['ticker']))
    if day not in a['live']:
        a['live'][day]={'model':m['model'],'recorded_at':data['updated_at'],'universe':ids,'ranking_universe':sorted(data['stocks']),'valid':m['valid'],'picks':picks}
        save(a)
    print('STRENGTH_LIVE',day,len(picks),'archived days',len(a['live']),flush=True)
def backfill():
    import pandas as pd
    heat=read(ROOT/'data/heatmap.json')
    ids=sorted({str(s['ticker']) for g in heat['sectors'] for s in g['stocks']})
    names={str(s['ticker']):s['name'] for g in heat['sectors'] for s in g['stocks']}
    idx=pd.Series({r['date']:r['index'] for r in read(ROOT/'data/market_monitor.json')['raw'] if r.get('index')}).sort_index()
    series={x:{} for x in ('close','volume')}
    for k in ids:
        p=ROOT/'data/daily_k'/(k+'.json')
        if not p.exists(): continue
        b=pd.DataFrame(read(p)['bars']).drop_duplicates('time',keep='last').set_index('time').sort_index()
        for x in series: series[x][k]=pd.to_numeric(b[x],errors='coerce').reindex(idx.index)
    C,V=[pd.DataFrame(series[x],index=idx.index).where(lambda x:x>0) for x in series]
    r5=C/C.shift(5)-1;r10=C/C.shift(10)-1;r20=C/C.shift(20)-1
    jump=C.pct_change(fill_method=None).abs().gt(.22)
    vol=V.rolling(5,min_periods=4).mean()/V.rolling(20,min_periods=18).mean()
    gap=C/C.rolling(21,min_periods=21).max()-1
    ok=C.rolling(21,min_periods=21).count().eq(21)&V.rolling(20,min_periods=18).count().ge(18)&vol.notna()&~jump.rolling(21,min_periods=1).max().gt(0)
    u=ok&(gap>=-.10)
    for p,r in [(5,r5),(10,r10),(20,r20)]: u=u&r.gt((idx/idx.shift(p)-1).clip(lower=0),axis=0)
    score=100*(.7*(.25*r5+.35*r10+.40*r20).where(u).rank(axis=1,pct=True)+.3*vol.where(u).rank(axis=1,pct=True))
    a=load()
    cutoff='2026-12-02'
    dates=[d for d in idx.index if '2025-01-02'<=d<=cutoff]
    if not dates or dates[0]!='2025-01-02' or dates[-1]!=cutoff: raise ValueError('Missing requested calendar')
    for d in dates:
        if d in a['backtest']: continue
        order=score.loc[d].dropna().sort_values(ascending=False,kind='stable')
        a['backtest'][d]={'valid':int(ok.loc[d].sum()),'picks':[{'ticker':k,'score':float(v),'returns_pct':[float(r.at[d,k]*100) for r in (r5,r10,r20)],'gap_pct':float(gap.at[d,k]*100),'volume_ratio':float(vol.at[d,k])} for k,v in order.items()]}
    a['backtest_metadata']={'source':'daily_k raw prices; current heatmap universe; retrospective reconstruction of strength_rotation_deep.py','universe':ids,'names':names,'start':dates[0],'end':dates[-1]}
    save(a)
    print('STRENGTH_BACKFILL',len(a['backtest']),dates[0],dates[-1],sum(len(v['picks']) for v in a['backtest'].values()),flush=True)
if __name__=='__main__':
    import sys
    if '--backfill' in sys.argv: backfill()
    else: live(read(ROOT/'data/stock_trend.json'))
