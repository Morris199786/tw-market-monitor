"""VC-P2 margin-only annual cap universe. Heatmap and cash pool stay independent."""
import math, re, time, urllib.request, urllib.parse, json
from sources import ROOT, load_json, save_json
from stock_trend_history import parse_date, ensure_close_history

PATH=ROOT/'data/vcp2_d500_pool.json'
YEAR_END={2024:'2024-12-31',2025:'2025-12-31',2026:'2026-12-31',2027:'2027-12-30'}
TECH={str(i) for i in range(24,33)}
def signal_year(day):
    y=int(day[:4])
    if day[5:]>='12-24' and y not in YEAR_END:
        raise RuntimeError('D500 year-end calendar not verified: '+str(y))
    return y+int(day==YEAR_END.get(y))
def heat_ids():
    return {str(s['ticker']) for g in load_json(ROOT/'data/sectors.json',{})['sectors'] for s in g['stocks']}
def positive(v):
    try:
        n=float(str(v).replace(',','').strip())
        return n if math.isfinite(n) and n>0 else None
    except (ValueError,TypeError):
        return None
def read_pool():
    cfg=load_json(PATH,{})
    if cfg.get('schema')!=1 or cfg.get('method')!='combined-market-top500-then-tech-24-32':
        raise RuntimeError('Verified D500 membership absent')
    return cfg
def pool_for_day(day,heat=None,cfg=None):
    cfg=cfg or read_pool()
    y=str(signal_year(day))
    p=cfg['years'].get(y)
    if not p or not p.get('market_caps') or int(p['date'][:4])!=int(y)-1:
        raise RuntimeError('D500 annual membership unavailable: '+y)
    return set(p['market_caps']) | (heat if heat is not None else heat_ids())
def fetch_json(url,params):
    for attempt in range(3):
        try:
            req=urllib.request.Request(url+'?'+urllib.parse.urlencode(params),headers={'User-Agent':'Mozilla/5.0','Accept':'application/json'})
            with urllib.request.urlopen(req,timeout=45) as r:return json.load(r)
        except Exception as e:
            print('D500_SOURCE_RETRY',url,str(e)[:150],flush=True)
            if attempt<2:time.sleep(2+attempt)
    raise RuntimeError('D500 source unavailable '+url)
def issued_shares(payload,day):
    out={}
    for t in payload.get('tables') or [payload]:
        dates=[parse_date(obj.get(k)) for obj in (payload,t) for k in ('date','reportDate','report_date')]
        if day not in dates or any(x and x!=day for x in dates):continue
        fields=[re.sub(r'\s+','',str(x)) for x in t.get('fields',t.get('aaFields',[]))]
        code=next((i for i,x in enumerate(fields) if x in ('證券代號','股票代號','代號')),None)
        count=next((i for i,x in enumerate(fields) if x in ('發行股數','發行股數(股)','上市股數','上櫃股數','已發行股數','發行股份總數')),None)
        if code is None or count is None:continue
        for r in t.get('data',t.get('aaData',[])):
            v=positive(r[count])
            if v:out[str(r[code]).strip()]=v
    return out
def refresh_if_needed(day):
    cfg=read_pool(); y=signal_year(day)
    if str(y) in cfg['years']:return cfg
    cutoff=YEAR_END.get(y-1)
    if not cutoff or cutoff>day:raise RuntimeError('D500 missing verified prior year-end')
    row=ensure_close_history(dates=[cutoff])[0]
    if row['date']!=cutoff or row.get('source')!='date-verified official TWSE + TPEx close':raise RuntimeError('D500 year-end close not verified')
    caps={};audit={}
    for market in ('twse','tpex'):
        prices={k:positive(v.get('price')) for k,v in row['stocks'].items() if len(k)==4 and k.isdigit() and k[0]!='0' and v.get('market')==market}
        prices={k:v for k,v in prices.items() if v}
        if len(prices)<(500 if market=='twse' else 300):raise RuntimeError('D500 market close coverage')
        sources=([('https://www.twse.com.tw/rwd/zh/fund/MI_QFIIS',dict(date=cutoff.replace('-',''),selectType='ALLBUT0999',response='json')),('https://www.twse.com.tw/fund/MI_QFIIS',dict(date=cutoff.replace('-',''),selectType='ALLBUT0999',response='json'))] if market=='twse' else [('https://www.tpex.org.tw/www/zh-tw/afterTrading/dailyQuotes',dict(date=cutoff.replace('-','/'),response='json')),('https://www.tpex.org.tw/www/zh-tw/insti/qfii',dict(date=cutoff.replace('-','/'),response='json'))])
        best={};used=None
        for url,params in sources:
            try:
                s=issued_shares(fetch_json(url,params),cutoff)
                if len(set(s)&set(prices))>len(set(best)&set(prices)):best=s;used=url
                if set(prices)<=set(best):break
            except Exception as e:print('D500_SHARES_ERROR',market,str(e),flush=True)
        if set(prices)-set(best):raise RuntimeError('D500 incomplete dated shares '+market+' '+str(len(set(prices)-set(best))))
        for k,v in prices.items():
            if k in caps:raise RuntimeError('D500 duplicate market code '+k)
            caps[k]=v*best[k]
        audit[market]={'count':len(prices),'source':used}
    ranked=sorted(caps,key=lambda k:(-caps[k],k))[:500]
    master=load_json(ROOT/'data/master.json',{})['stocks']
    if len(ranked)!=500 or any(not master.get(k,{}).get('industry') for k in ranked):raise RuntimeError('D500 industry coverage incomplete')
    selected={k:caps[k] for k in ranked if str(master[k]['industry']).zfill(2) in TECH}
    if len(selected)<100:raise RuntimeError('D500 technology classification incomplete')
    cfg['years'][str(y)]={'date':cutoff,'market_caps':selected,'market_coverage':len(caps),'audit':audit}
    save_json(PATH,cfg)
    print('D500_ANNUAL_REFRESH',y,cutoff,len(selected),len(set(selected)|heat_ids()),flush=True)
    return cfg
