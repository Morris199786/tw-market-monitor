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
for n in (26,52,104,156,200,260):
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
signals=w.loc[w[[f"signal_{n}" for n in (26,52,104,156,200,260)]].any(axis=1)]
signals.to_csv(out/"SOXL_4sigma_signals.csv",index_label="week_ending")
summary={"source":"Yahoo Finance via yfinance","volume_basis":"vendor reported; split adjustment requires independent verification","daily_rows":len(d),"start":str(d.index[0].date()),"end":str(d.index[-1].date()),"completed_weeks":len(w),"signal_counts":{str(n):int(w[f"signal_{n}"].sum()) for n in (26,52,104,156,200,260)}}
(out/"summary.json").write_text(json.dumps(summary,indent=2))
print(json.dumps(summary,indent=2))
print(signals[["last_session","Volume","z_26","z_52","z_104","z_156","z_200","z_260"]].to_string())

# Compare split-neighborhood volumes and implied raw share counts.
split_factor=d["Stock Splits"].replace(0,1).shift(-1,fill_value=1).iloc[::-1].cumprod().iloc[::-1]
audit=d[["Close","Volume","Stock Splits"]].copy()
audit["future_split_factor"]=split_factor
audit["implied_unadjusted_volume"]=audit.Volume/split_factor
audit["implied_unadjusted_close"]=audit.Close*split_factor
audit["volume_divisible_by_factor"]=audit.Volume%split_factor==0
print("SPLIT AUDIT")
for date in d.index[d["Stock Splits"]!=0]:
    print(audit.loc[date-pd.Timedelta(days=7):date+pd.Timedelta(days=7)].to_string())
print(audit.groupby("future_split_factor").volume_divisible_by_factor.agg(["count","mean"]).to_string())
audit.to_csv(out/"split_audit.csv")
# Close times shares estimates notional; Yahoo split-adjusted volume assumption.
w["dollar_volume_est"]=(d.Close*d.Volume).resample("W-FRI").sum().reindex(w.index)
for n in (26,52,104,156,200,260):
    base=w.dollar_volume_est.shift(1).rolling(n,min_periods=n)
    w[f"dollar_z_{n}"]=(w.dollar_volume_est-base.mean())/base.std(ddof=1).replace(0,float("nan"))
    w[f"dollar_signal_{n}"]=w[f"dollar_z_{n}"]>=4
# Event-local trough: lowest SOX close within 20 sessions before to 60 after signal.
# Future window is descriptive only; incomplete windows explicitly marked.
for idx,row in w.iterrows():
    pos=s.index.get_loc(row.last_session)
    window=s.Close.iloc[max(0,pos-20):pos+61]
    low=window.idxmin()
    w.loc[idx,"local_low_date"]=str(low.date())
    w.loc[idx,"sessions_to_low"]=s.index.get_loc(low)-pos
    w.loc[idx,"low_window_complete"]=pos+60<len(s)
    w.loc[idx,"return_to_local_low"]=window.min()/s.Close.iloc[pos]-1
w.to_csv(out/"SOXL_weekly.csv",index_label="week_ending")
mask=w.signal_52 | w.dollar_signal_52
cols=["last_session","Volume","z_52","dollar_z_52","sessions_to_low","local_low_date","low_window_complete","SOX_return_20d","SOX_return_60d"]
print("52W SHARE OR DOLLAR SIGNALS")
print(w.loc[mask,cols].to_string())
w.loc[mask].to_csv(out/"share_or_dollar_52w_signals.csv")

# TradingView comparison: 200-bar SMA and population SD including current bar,
# plus strictly prior 200 completed weeks for prospective signals.
b200=w.Volume.rolling(200,min_periods=200)
w["tv_mean_200"]=b200.mean()
w["tv_std_200"]=b200.std(ddof=0)
w["tv_z_200"]=(w.Volume-w.tv_mean_200)/w.tv_std_200.replace(0,float("nan"))
w["tv_upper_4sigma"]=w.tv_mean_200+4*w.tv_std_200
w["tv_upper_2_5sigma"]=w.tv_mean_200+2.5*w.tv_std_200
w["tv_signal_200"]=w.tv_z_200>=4
w["prior_population_z_200"]=(w.Volume-w.mean_200)/w.Volume.shift(1).rolling(200).std(ddof=0).replace(0,float("nan"))
cols=["last_session","Volume","mean_200","z_200","tv_mean_200","tv_z_200","dollar_z_200","sessions_to_low","local_low_date","low_window_complete","SOX_return_5d","SOX_return_10d","SOX_return_20d","SOX_return_60d"]
mask=w.signal_200|w.tv_signal_200|w.dollar_signal_200
w.loc[mask,cols].to_csv(out/"SOXL_200w_signals.csv")
print("200W SIGNALS")
print(w.loc[mask,cols].to_string())
print("ORIGINAL CHART WEEKS")
print(w.reindex(pd.to_datetime(["2020-03-20","2022-10-14","2025-04-11","2026-11-27"]))[cols].to_string())
# Include incomplete current week only for chart replication, never backtest.
live=d.Volume.resample("W-FRI").sum()
m=live.rolling(200).mean(); sd=live.rolling(200).std(ddof=0)
live_compare=pd.DataFrame({"volume":live,"mean":m,"std":sd,"z":(live-m)/sd,"upper4":m+4*sd,"upper2_5":m+2.5*sd})
print("LATEST CHART COMPARISON (last week may be incomplete)")
print(live_compare.tail(5).to_string())
live_compare.to_csv(out/"SOXL_200w_chart_comparison.csv")
w.to_csv(out/"SOXL_weekly.csv",index_label="week_ending")
summary["tv_200_signal_count"]=int(w.tv_signal_200.sum())
summary["dollar_200_signal_count"]=int(w.dollar_signal_200.sum())
(out/"summary.json").write_text(json.dumps(summary,indent=2))
