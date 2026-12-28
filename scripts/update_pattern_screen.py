"""Independent all-TWSE/TPEx pattern screen. Never touches AI account or sends push."""
import argparse,json,sys
from pathlib import Path
from datetime import datetime
from zoneinfo import ZoneInfo
from concurrent.futures import ThreadPoolExecutor,as_completed
import update_daily_k as candles
from pattern_frames import build as build_frames
from pattern_quality import ORDER, VERSION as QUALITY_VERSION
from minervini_patterns import VERSION,RULES,clean_bars,trend,analyze,rs_ranks,limit_companies,separate_lists
ROOT=Path(__file__).resolve().parents[1]
TZ=ZoneInfo('Asia/Taipei')


def snapshots(root,as_of):
    """Date-verified official closes for every listed stock, saved once per session."""
    out={}
    for p in sorted((root/'data/history/stock-trend-market').glob('????-??-??.json')):
        if p.stem<=as_of:
            doc=candles.read(p,{})
            if doc.get('date')==p.stem and doc.get('stocks'):out[p.stem]=doc['stocks']
    return out


def load_bars(root,ticker,closes,as_of):
    """Stored history plus the official closes after it. Never leaves a silent gap."""
    docs=[candles.read(root/'data'/d/(ticker+'.json'),{}) for d in ('pattern_history','daily_k')]
    doc=max(docs,key=lambda d:(d['bars'][-1]['time'] if d.get('bars') else ''))
    rows=list(doc.get('bars') or [])
    if rows and closes and rows[-1]['time']>=min(closes):
        last=rows[-1]['time']
        for day in sorted(closes):
            q=closes[day].get(ticker)
            if day>last and q and q.get('price') and q.get('open'):
                rows.append(dict(time=day,open=q['open'],high=q['high'],low=q['low'],close=q['price'],volume=q['volume']))
    return clean_bars(rows,as_of),doc.get('price_basis','未還原日K')


def scan(root,as_of):
    data=root/'data';master=candles.read(data/'master.json',{}).get('stocks',{})
    universe={t:m for t,m in master.items() if len(t)==4 and t.isdigit() and not t.startswith('0') and m.get('market') in ('twse','tpex')}
    histories={};excluded={};basis={};listings={};closes=snapshots(root,as_of);starts=[]
    for t in universe:
        try:bars,price_basis=load_bars(root,t,closes,as_of)
        except (ValueError,TypeError):excluded[t]='invalid_history';continue
        if not bars:excluded[t]='missing_history';continue
        if bars[-1]['time']!=as_of:excluded[t]='stale_history';continue
        # Price discontinuities inside the most recent base can mimic patterns.
        # Raw-price source cannot certify corporate actions: quarantine large gaps.
        if any(abs(bars[i]['close']/bars[i-1]['close']-1)>.25 for i in range(max(1,len(bars)-130),len(bars))):
            excluded[t]='price_discontinuity';continue
        basis[t]=price_basis;starts.append(bars[0]['time'])
        if len(bars)>=253:histories[t]=bars
        elif len(bars)>=60:listings[t]=bars
        else:excluded[t]='short_history'
    # 資料起點晚於多數股票的才是新上市股；起點相同只代表歷史抓得不夠長。
    window=min(starts) if starts else ''
    for t in [t for t,b in listings.items() if b[0]['time']<=window]:
        excluded[t]='short_history';del listings[t]
    ranks=rs_ranks(histories);items=[];tt=0
    for t,bars in [*histories.items(),*listings.items()]:
        new=t in listings
        if not new:
            checks=trend(bars,ranks.get(t));tt+=int(bool(checks) and all(x['passed'] for x in checks))
        for s in analyze(bars,ranks.get(t),include_observations=True,new_listing=new):
            s.update(ticker=t,name=universe[t].get('name',t),market=universe[t]['market'],as_of=as_of,
                price=bars[-1]['close'],price_basis=basis[t],id=t+'-'+s['pattern'],chart_path='data/pattern_charts/'+t+'.json')
            for seg in s['segments']+s['zones']:
                seg['start_date']=bars[seg['start']]['time'];seg['end_date']=bars[seg['end']]['time']
            s['start_date']=bars[s['start']]['time'];s['end_date']=bars[s['end']]['time']
            s['sessions']=s['end']-s['start']+1
            items.append(s)
    order={'breakout':0,'near':1,'unconfirmed':2,'forming':3,'failed':4}
    items.sort(key=lambda s:(ORDER[s['quality']['tier']],order[s['status']],-(s['rs'] or 0),abs(s['distance_pct']),s['ticker']))
    matched_stocks=len({i['ticker'] for i in items})
    qualified,observations=separate_lists(items,10)
    observation_matches=len({i['ticker'] for i in items if not i.get('qualified')})
    qualified_matches=len({i['ticker'] for i in items if i.get('qualified')})
    items=qualified+observations
    frames=build_frames(as_of,universe,{**histories,**listings},items)
    frames['quality_version']=QUALITY_VERSION
    shown=set(frames['stocks']) | {s['ticker'] for s in items};charts=data/'pattern_charts'
    for old in charts.glob('*.json'):
        if old.stem not in shown:old.unlink()
    for t in sorted(shown):
        candles.write(charts/(t+'.json'),dict(ticker=t,as_of=as_of,price_basis=basis[t],bars=histories.get(t) or listings[t]))
    counts={reason:sum(v==reason for v in excluded.values()) for reason in sorted(set(excluded.values()))}
    result=dict(schema=1,version=VERSION,quality_version=QUALITY_VERSION,as_of=as_of,generated_at=datetime.now(TZ).isoformat(timespec='seconds'),
        scope='全上市／上櫃普通股；不含興櫃、ETF、權證及特別股',
        coverage=dict(registered=len(universe),eligible=len(histories)+len(listings),new_listings=len(listings),excluded=counts,trend_pass=tt,
            max_companies=10,matched_stocks=matched_stocks,rs_population=len(ranks),candidate_stocks=len({i['ticker'] for i in qualified}),patterns=len(qualified),
            qualified_matches=qualified_matches,observation_matches=observation_matches,observation_stocks=len({i['ticker'] for i in observations}),
            complete_history=len(histories)+len(listings)+counts.get('short_history',0)==len(universe)),
        price_note='沿用未還原OHLC；除權息、減資及分割可能影響辨識。近130日單日價格跳動超過25%先排除；不等於完整公司行動校正。',
        rules=RULES,items=items,qualified=qualified,observations=observations)
    candles.write(data/'pattern_frames.json',frames)
    candles.write(data/'pattern_screen.json',result)
    candles.write(data/'pattern_snapshots'/(as_of+'.json'),result)
    candles.write(data/'pattern_coverage.json',dict(as_of=as_of,excluded=excluded))
    print(json.dumps(result['coverage'],ensure_ascii=False),flush=True)
    return result


def collect(root,as_of,budget):
    """Reuse validated collector but use an independent cache and full registry.
    Bounded bootstraps resume missing histories first, never just the tech pool.
    """
    candles.ROOT=root;candles.DEST=root/'data/pattern_history';candles.TARGET_DATE=as_of
    now=datetime.now(TZ);master=candles.read(root/'data/master.json',{}).get('stocks',{})
    universe={t:m for t,m in master.items() if len(t)==4 and t.isdigit() and not t.startswith('0') and m.get('market') in ('twse','tpex')}
    if len(universe)<1500:raise ValueError('All-market registry unexpectedly small; abort rather than claim full coverage')
    from stock_trend_history import completed_sessions,ensure_close_history
    ensure_close_history(dates=completed_sessions(10,now))
    official,errors=candles.fetch_official(now)
    if candles.TARGET_DATE!=as_of:raise ValueError('Official source target date differs from requested completed date')
    tasks=[];first=min(snapshots(root,as_of))
    # Seed independent cache with valid existing historical bars; do not mutate daily_k.
    for t,m in universe.items():
        dest=candles.DEST/(t+'.json');doc=candles.read(dest,{})
        if not doc:
            old=candles.read(root/'data/daily_k'/(t+'.json'),{})
            if old:doc=old;candles.write(dest,doc)
        # 已有歷史者由每日官方收盤快照接續，不必每天重抓全市場。
        if not doc.get('bars') or doc['bars'][-1]['time']<first:tasks.append((t,m,not bool(doc.get('bars'))))
    tasks.sort(key=lambda x:(not x[2],x[0]))
    results={}
    with ThreadPoolExecutor(max_workers=4) as pool:
        fs={pool.submit(candles.fetch_with_market_status,t,m,now,official,errors):t for t,m,_ in tasks[:budget]}
        for f in as_completed(fs):
            t=fs[f]
            try:
                value,status,_=f.result();results[t]=status
            except Exception as e:results[t]=str(e)[:180]
            if len(results)%25==0:print(f'pattern history {len(results)}/{len(fs)}',flush=True)
    candles.write(root/'data/pattern_history_status.json',dict(as_of=as_of,requested=len(tasks),attempted=len(results),
        budget=budget,official_errors=errors,results=results))
    if tasks and not any(v in ('updated','cached') for v in results.values()):
        print('WARNING: source refresh returned no success; stale histories are excluded from screening',flush=True)


if __name__=='__main__':
    p=argparse.ArgumentParser();p.add_argument('--root',type=Path,default=ROOT);p.add_argument('--as-of')
    p.add_argument('--refresh',action='store_true');p.add_argument('--budget',type=int,default=300);a=p.parse_args()
    day=a.as_of
    if not day and a.refresh:
        from stock_trend_history import completed_sessions
        day=completed_sessions(1)[-1]
    day=day or max(snapshots(a.root,'9999-12-31'),default=None)
    if not day:sys.exit('No completed market date')
    if a.refresh:collect(a.root,day,a.budget)
    scan(a.root,day)
