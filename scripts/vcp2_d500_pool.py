"""VC-P2 margin-only annual cap universe. Heatmap and cash pool stay independent."""
import math, re, time, urllib.request, urllib.parse, json
from sources import ROOT, load_json, save_json
from stock_trend_history import parse_date, ensure_close_history

PATH=ROOT/'data/vcp2_d500_pool.json'
YEAR_END={2024:'2024-12-31',2025:'2025-12-31',2026:'2026-12-31',2027:'2027-12-30'}
TECH={str(i) for i in range(24,33)}
TPEX_CLOSE='https://www.tpex.org.tw/openapi/v1/tpex_mainboard_daily_close_quotes'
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
            target=url+'?'+urllib.parse.urlencode(params) if params else url
            headers={'User-Agent':'Mozilla/5.0','Accept':'application/json'}
            if '_' in params:
                headers['Cache-Control']='no-cache'
            req=urllib.request.Request(target,headers=headers)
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
        count=next((i for i,x in enumerate(fields) if x in ('發行股數','發行股數(股)','發行股數(A)','上市股數','上櫃股數','已發行股數','發行股份總數')),None)
        if code is None or count is None:continue
        for r in t.get('data',t.get('aaData',[])):
            v=positive(r[count])
            if v and v.is_integer():out[str(r[code]).strip()]=v
    return out

def tpex_close_shares(rows,day,prices):
    """TPEx OpenAPI Capitals is the issued share count in dailyQuotes."""
    if not isinstance(rows,list) or not rows:
        raise ValueError('Missing TPEx closing quotes')
    out={}
    for row in rows:
        if parse_date(row.get('Date'))!=day:
            raise ValueError('TPEx close snapshot date mismatch')
        code=str(row['SecuritiesCompanyCode']).strip()
        if code not in prices:continue
        count=positive(row.get('Capitals'))
        if code in out or not count or not count.is_integer() or positive(row.get('Close'))!=prices[code]:
            raise ValueError('TPEx share count or close mismatch: '+code)
        out[code]=count
    return out

def dated_shares(market,cutoff,prices):
    if market=='twse':
        params=dict(date=cutoff.replace('-',''),selectType='ALLBUT0999',response='json')
        # A cached "date not yet available" can outlive publication. Request
        # a fresh copy only after both dated URLs fail. Share a cache key
        # across retries in one five-minute polling interval.
        fresh=dict(selectType=params['selectType'],response='json',date=params['date'],_=int(time.time()//300))
        sources=[('https://www.twse.com.tw/rwd/zh/fund/MI_QFIIS',params),
                 ('https://www.twse.com.tw/fund/MI_QFIIS',params),
                 ('https://www.twse.com.tw/fund/MI_QFIIS',fresh)]
    else:
        params=dict(date=cutoff.replace('-','/'),response='json')
        sources=[('https://www.tpex.org.tw/www/zh-tw/afterTrading/dailyQuotes',params),
                 (TPEX_CLOSE,{}),('https://www.tpex.org.tw/www/zh-tw/insti/qfii',params)]
    missing=len(prices)
    for url,params in sources:
        try:
            payload=fetch_json(url,params)
            if url==TPEX_CLOSE:
                shares=tpex_close_shares(payload,cutoff,prices)
            else:
                if payload.get('stat') not in ('OK','ok',None,''):
                    raise ValueError(str(payload['stat'])[:150])
                shares=issued_shares(payload,cutoff)
            gap=len(prices.keys()-shares.keys())
            if not gap:return shares,url
            missing=min(missing,gap)
            print('D500_SHARES_PARTIAL',url,cutoff,gap,flush=True)
        except Exception as e:
            print('D500_SHARES_ERROR',url,cutoff,str(e),flush=True)
    raise RuntimeError(f'D500 incomplete dated shares {market} {missing} on {cutoff}')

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
        best,used=dated_shares(market,cutoff,prices)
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
