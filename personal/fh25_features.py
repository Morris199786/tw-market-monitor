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
        if not p.exists():
            continue
        q=json.loads(p.read_text())
        if q.get("date")!=d or q.get("source")!="date-verified official TWSE + TPEx close":
            raise ValueError("unverified snapshot "+d)
        snapshots[d]=q["stocks"]
    return {k:adjusted_ma20(k,days,snapshots) for k in stocks}
