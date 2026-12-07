"""Cash-only MA20 on a dated, corporate-action-adjusted close basis.
Never substitute raw/unverified candles across ex-rights events.
"""
import math
from pathlib import Path
import json

def positive(v):
    return isinstance(v,(int,float)) and not isinstance(v,bool) and math.isfinite(v) and v>0

def adjusted_ma20(ticker, days, snapshots):
    if len(days)<20: return None
    days=days[-20:]
    closes=[]
    for day in days:
        row=snapshots.get(day,{}).get(ticker,{})
        c=row.get("price")
        if not positive(c): return None
        if closes:
            ch=row.get("change")
            if not isinstance(ch,(int,float)) or not math.isfinite(ch): return None
            ref=c-ch
            if not positive(ref): return None
            prev=closes[-1]
            factor=ref/prev
            if abs(ref-prev)>max(.011,prev*.00001):
                closes=[x*factor for x in closes]
        closes.append(c)
    return sum(closes)/20

def features(root, dates, stocks):
    days=dates[-20:]
    if len(days)<20: raise ValueError("missing 20 exchange sessions")
    snapshots={}
    for d in days:
        p=Path(root)/"history"/"stock-trend-market"/(d+".json")
        if p.exists():
            q=json.loads(p.read_text())
        else:
            q={}
        if q.get("date")!=d or q.get("source")!="date-verified official TWSE + TPEx close":
            # Reuse verified local quote history if available; otherwise recover only missing sessions.
            import sys
            sys.path.insert(0,str(Path(root).resolve().parent/"scripts"))
            from stock_trend_history import fetch_official_market
            quotes={}
            for market in ("twse","tpex"):
                quotes.update(fetch_official_market(d,market))
            q={"date":d,"source":"date-verified official TWSE + TPEx close","stocks":quotes}
            p.parent.mkdir(parents=True,exist_ok=True)
            # This is a temporary workflow checkout, not a production data write.
            if not p.exists(): p.write_text(json.dumps(q,ensure_ascii=False,allow_nan=False))
        snapshots[d]=q["stocks"]
    return {k:adjusted_ma20(k,days,snapshots) for k in stocks}
