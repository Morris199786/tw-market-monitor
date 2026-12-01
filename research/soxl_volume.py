import pathlib, json
import pandas as pd
import yfinance as yf
import exchange_calendars as xc
from datetime import datetime
from zoneinfo import ZoneInfo
out=pathlib.Path("research-output")
out.mkdir(exist_ok=True)
now=pd.Timestamp(datetime.now(ZoneInfo("America/New_York")))
cal=xc.get_calendar("XNYS")
sessions=cal.sessions_in_range("2010-03-11",now.date())
last=sessions[-1]
if now.tz_convert("UTC") < cal.session_close(last):
    sessions=sessions[:-1]
expected=pd.DatetimeIndex(sessions).tz_localize(None)
def fetch(symbol):
    d=yf.Ticker(symbol).history(start="2010-03-11",end=(expected[-1]+pd.Timedelta(days=1)).strftime("%Y-%m-%d"),auto_adjust=False,actions=True,raise_errors=True)
    d.index=d.index.tz_localize(None).normalize()
    d=d.loc[d.index<=expected[-1]]
    if d.index.has_duplicates or not expected.equals(d.index):
        raise RuntimeError(f"{symbol}: missing sessions {expected.difference(d.index).tolist()[:20]}, extra {d.index.difference(expected).tolist()[:20]}")
    if d[["Open","High","Low","Close","Volume"]].isna().any().any():
        raise RuntimeError(f"{symbol}: missing OHLCV")
    d.to_csv(out/(symbol.replace("^","")+"_daily.csv"),index_label="date")
    return d
d=fetch("SOXL")
s=fetch("^SOX")
# Yahoo historical volume is vendor-reported; retain unchanged and flag split events.
w=d.resample("W-FRI").agg({"Volume":"sum","Close":"last","Stock Splits":"max"})
w["last_session"]=d.index.to_series().resample("W-FRI").max()
# Exclude unfinished exchange weeks (including weeks ending on holiday).
future=cal.sessions_in_range(expected[-1],expected[-1]+pd.Timedelta(days=7))
future=pd.DatetimeIndex(future).tz_localize(None)
if any((future>expected[-1]) & (future<=w.index[-1])):
    w=w.iloc[:-1]
for n in (26,52,104,156,260):
    base=w.Volume.shift(1).rolling(n,min_periods=n)
    w[f"mean_{n}"]=base.mean()
    w[f"std_{n}"]=base.std(ddof=1)
    w[f"threshold_{n}"]=w[f"mean_{n}"]+4*w[f"std_{n}"]
    w[f"z_{n}"]=(w.Volume-w[f"mean_{n}"])/w[f"std_{n}"].replace(0,float("nan"))
    w[f"signal_{n}"]=w[f"z_{n}"]>=4
w["SOX_close"]=s.Close.reindex(pd.DatetimeIndex(w.last_session)).to_numpy()
for h in (5,10,20,60):
    w[f"SOX_return_{h}d"]=((s.Close.shift(-h)/s.Close-1).reindex(pd.DatetimeIndex(w.last_session))).to_numpy()
w.to_csv(out/"SOXL_weekly.csv",index_label="week_ending")
signals=w.loc[w[[f"signal_{n}" for n in (26,52,104,156,260)]].any(axis=1)]
signals.to_csv(out/"SOXL_4sigma_signals.csv",index_label="week_ending")
summary={"source":"Yahoo Finance via yfinance","volume_basis":"vendor reported; split adjustment requires independent verification","daily_rows":len(d),"start":str(d.index[0].date()),"end":str(d.index[-1].date()),"completed_weeks":len(w),"signal_counts":{str(n):int(w[f"signal_{n}"].sum()) for n in (26,52,104,156,260)}}
(out/"summary.json").write_text(json.dumps(summary,indent=2))
print(json.dumps(summary,indent=2))
print(signals[["last_session","Volume","z_26","z_52","z_104","z_156","z_260"]].to_string())
