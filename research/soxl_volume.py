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
    if symbol == "^VIX":
        if d.index.has_duplicates:
            raise RuntimeError("VIX duplicate dates")
        extra=d.index.difference(expected)
        print("VIX non-SOX-session dates excluded:",extra.tolist())
        d=d.loc[d.index.isin(expected)].copy()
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

# VIX confirmation, causal event grouping: new event after 60 sessions without a 4sigma week.
v=fetch("^VIX")
q=pd.DataFrame({"sox":s.Close,"open":s.Open,"vix":v.Close})
q["ma10"]=q.sox.rolling(10).mean()
q["ma20"]=q.sox.rolling(20).mean()
q["vix_high10"]=q.vix.rolling(10).max()
q["vix_ma5"]=q.vix.rolling(5).mean()
q["vix_drop10"]=q.vix/q.vix_high10-1
q["vix_down3"]=q.vix<q.vix.shift(3)
q["vix_cool"]= (q.vix_drop10<=-.20)&(q.vix<q.vix_ma5)
q["vix_elevated_cool"]=(q.vix_high10>=30)&q.vix_cool
q["sox_dd60"]=q.sox/q.sox.rolling(60).max()-1
q.to_csv(out/"SOX_VIX_daily.csv")
signals=[s.index.get_loc(x) for x in w.loc[w.tv_signal_200,"last_session"]]
events=[i for k,i in enumerate(signals) if k==0 or i-signals[k-1]>60]
rules={"A_explosion":lambda i,t:True,"B_wait5":lambda i,t:t>=i+5,"C_VIX_down3":lambda i,t:bool(q.vix_down3.iloc[t]),"D_VIX_cool20pct":lambda i,t:bool(q.vix_cool.iloc[t]),"E_VIX_peak30_cool20pct":lambda i,t:bool(q.vix_elevated_cool.iloc[t]),"F_SOX_MA10":lambda i,t:q.sox.iloc[t]>q.ma10.iloc[t],"G_VIX_cool_MA10":lambda i,t:bool(q.vix_cool.iloc[t]) and q.sox.iloc[t]>q.ma10.iloc[t],"H_VIX_cool_MA20":lambda i,t:bool(q.vix_cool.iloc[t]) and q.sox.iloc[t]>q.ma20.iloc[t]}
rows=[]
for i in events:
    for name,rule in rules.items():
        t=next((t for t in range(i,min(i+21,len(q))) if rule(i,t)),None)
        row={"event":str(q.index[i].date()),"rule":name,"signal":str(q.index[t].date()) if t is not None else None,"delay":t-i if t is not None else None}
        if t is not None and t+1<len(q):
            e=t+1; price=q.open.iloc[e]
            row.update(entry=str(q.index[e].date()),vix_at_signal=q.vix.iloc[t],vix_drop=q.vix_drop10.iloc[t])
            for h in (5,10,20,60):
                if e+h-1<len(q):
                    path=q.sox.iloc[e:e+h]
                    row[f"ret{h}"]=path.iloc[-1]/price-1
                    row[f"mae{h}"]=s.Low.iloc[e:e+h].min()/price-1
        rows.append(row)
res=pd.DataFrame(rows)
res.to_csv(out/"SOXL_VIX_event_backtest.csv",index=False)
print("VIX EVENT BACKTEST")
print(res.to_string(index=False))
print("VIX RULE SUMMARY")
for name,g in res.groupby("rule"):
    print(name, "events",len(g),"triggered",g.signal.notna().sum(), "entered",g.entry.notna().sum())
    for h in (5,10,20,60):
        col=f"ret{h}"
        if col in g:
            a=g[col].dropna()
            print(h,"n",len(a),"mean",a.mean(),"win",(a>0).mean(),"avg_mae",g[f"mae{h}"].mean())
print("VIX CURRENT STATUS")
print(q.tail(15).to_string())
print("VIX EVENTS", [str(q.index[i].date()) for i in events])

# Predeclared threshold sensitivity; no SOX price filters.
# Compare same causal 60-session quiet-period definition at each threshold.
grid=[]
for threshold in (3,3.5,4,4.5,5,5.5,6):
    ss=[s.index.get_loc(x) for x in w.loc[w.tv_z_200>=threshold,"last_session"]]
    ee=[i for k,i in enumerate(ss) if k==0 or i-ss[k-1]>60]
    for rule in ("direct","vix_down3","vix_drop10","vix_drop15","vix_drop20","vix_drop25"):
        for i in ee:
            def qualifies(t):
                if rule=="direct": return True
                if rule=="vix_down3": return bool(q.vix_down3.iloc[t])
                drop=int(rule.replace("vix_drop",""))/100
                return q.vix_drop10.iloc[t]<=-drop and q.vix.iloc[t]<q.vix_ma5.iloc[t]
            t=next((t for t in range(i,min(i+21,len(q))) if qualifies(t)),None)
            row={"threshold":threshold,"rule":rule,"event":str(q.index[i].date()),"signal":str(q.index[t].date()) if t is not None else None,"delay":t-i if t is not None else None,"pending":t is None and i+20>=len(q)}
            if t is not None and t+1<len(q):
                e=t+1; price=q.open.iloc[e]
                row.update(entry=str(q.index[e].date()),vix=q.vix.iloc[t])
                for h in (5,10,20,60):
                    if e+h-1<len(q):
                        row[f"ret{h}"]=q.sox.iloc[e+h-1]/price-1
                        row[f"mae{h}"]=min(0,s.Low.iloc[e:e+h].min()/price-1)
            grid.append(row)
g=pd.DataFrame(grid)
g.to_csv(out/"SOXL_VIX_threshold_events.csv",index=False)
stats=[]
for (z,rule),a in g.groupby(["threshold","rule"]):
    row={"threshold":z,"rule":rule,"events":len(a),"triggered":a.signal.notna().sum(),"pending":int(a.pending.sum()),"mean_delay":a.delay.mean()}
    for h in (5,10,20,60):
        x=a[f"ret{h}"].dropna()
        row.update({f"n{h}":len(x),f"mean{h}":x.mean(),f"median{h}":x.median(),f"win{h}":(x>0).mean(),f"mae{h}":a[f"mae{h}"].mean(),f"worst_mae{h}":a[f"mae{h}"].min()})
    stats.append(row)
stats=pd.DataFrame(stats)
stats.to_csv(out/"SOXL_VIX_threshold_summary.csv",index=False)
print("THRESHOLD GRID SUMMARY")
print(stats[["threshold","rule","events","triggered","n20","mean20","win20","mae20","n60","mean60","win60","mae60"]].to_string(index=False))
print("THRESHOLD GRID CURRENT")
print(g.loc[g.event>="2026-10-01",["threshold","rule","event","signal","entry","pending"]].to_string(index=False))
# Sensitivity by crisis/year, not an out-of-sample optimization.
g["event_year"]=g.event.str[:4]
g.to_csv(out/"SOXL_VIX_threshold_events.csv",index=False)

# Short-horizon sensitivity grid, causal first signals and VIX-only controls.
# All rolling observations use closes available at signal time.
short_rows=[]
horizons=(5,10,20)
zgrid=(2.5,3,3.5,4,4.5,5,5.5,6,6.5,7,8)
rules_short={"direct":pd.Series(True,index=q.index)}
for look in (5,10,20):
    peak=q.vix.rolling(look).max()
    for drop in (.10,.15,.20,.25,.30):
        for floor in (0,25,30):
            rules_short[f"L{look}_D{int(drop*100)}_P{floor}"]=(q.vix/peak-1<=-drop)&(q.vix<q.vix_ma5)&(peak>=floor)
for lag in (3,5,10):
    rules_short[f"down{lag}"]=q.vix<q.vix.shift(lag)
def short_record(z,name,i,t,quiet):
    row={"threshold":z,"rule":name,"quiet":quiet,"event":str(q.index[i].date()),"signal":str(q.index[t].date()) if t is not None else None,"delay":t-i if t is not None else None}
    if t is not None and t+1<len(q):
        e=t+1; price=q.open.iloc[e]
        row["entry"]=str(q.index[e].date())
        for h in horizons:
            if e+h-1<len(q):
                row[f"ret{h}"]=q.sox.iloc[e+h-1]/price-1
                row[f"mae{h}"]=min(0,s.Low.iloc[e:e+h].min()/price-1)
    return row
for quiet in (20,60):
    for z in zgrid:
        ss=[s.index.get_loc(x) for x in w.loc[w.tv_z_200>=z,"last_session"]]
        ee=[i for k,i in enumerate(ss) if k==0 or i-ss[k-1]>quiet]
        for name,condition in rules_short.items():
            for i in ee:
                t=next((t for t in range(i,min(i+21,len(q))) if bool(condition.iloc[t])),None)
                short_rows.append(short_record(z,name,i,t,quiet))
    # VIX-only benchmark on same calendar start; first rising edge after quiet period.
    start=s.index.get_loc(w.loc[w.tv_z_200.notna(),"last_session"].iloc[0])
    for name,condition in rules_short.items():
        if name=="direct": continue
        ss=[i for i in range(start,len(q)) if bool(condition.iloc[i]) and not bool(condition.iloc[i-1])]
        ee=[i for k,i in enumerate(ss) if k==0 or i-ss[k-1]>quiet]
        for i in ee:
            short_rows.append(short_record(0,name,i,i,quiet))
sr=pd.DataFrame(short_rows)
sr.to_csv(out/"SOXL_VIX_short_events.csv",index=False)
short_stats=[]
for (quiet,z,name),a in sr.groupby(["quiet","threshold","rule"]):
    for h in horizons:
        valid=a.dropna(subset=[f"ret{h}"])
        if valid.empty: continue
        x=valid[f"ret{h}"]
        short_stats.append({"quiet":quiet,"threshold":z,"rule":name,"horizon":h,"events":len(a),"n":len(x),"coverage":len(x)/len(a),"mean":x.mean(),"median":x.median(),"win":(x>0).mean(),"mae":valid[f"mae{h}"].mean(),"worst_mae":valid[f"mae{h}"].min(),"delay":valid.delay.mean()})
st=pd.DataFrame(short_stats)
st.to_csv(out/"SOXL_VIX_short_summary.csv",index=False)
print("SHORT GRID TOPS (exploratory in-sample, minimum 4 completed events)")
for quiet in (20,60):
    for h in horizons:
        a=st[(st.quiet==quiet)&(st.horizon==h)&(st.threshold>0)&(st.n>=4)]
        print("quiet",quiet,"horizon",h)
        print(a.sort_values(["mean","n"],ascending=False).head(8).to_string(index=False))
print("SHORT DIRECT AND VIX BASELINES")
print(st[(st.quiet==60)&((st.rule=="direct")|((st.threshold==0)&st.rule.isin(["L5_D20_P25","L10_D20_P25","L20_D20_P25"])))].to_string(index=False))
print("SHORT GRID CURRENT")
print(sr[(sr.quiet==60)&(sr.threshold>0)&(sr.event>="2026-10-01")&sr.rule.isin(["direct","L5_D20_P25","L10_D20_P25","L20_D20_P25"])].to_string(index=False))

# Freeze previously selected rules; vary only volume lookback.
# Exclude the partial IPO week from the new sensitivity experiment.
# Also report original 200-week convention for exact replication.
ww=w.copy()
first_full=ww.index[0]+pd.Timedelta(days=7)
models=[("A_3.5_direct",3.5,"direct",20),("B_4_VIX_down10",4,"down10",60),("C_2.5_VIX_peak30_drop25",2.5,"L10_D25_P30",20),("D_3_VIX_down5",3,"down5",60),("E_6_direct",6,"direct",60),("F_4_direct",4,"direct",60)]
early=[]
for n in (13,26,52,78,100,150,200,260):
    vol=ww.Volume if n==200 else ww.Volume.loc[first_full:]
    roll=vol.rolling(n,min_periods=n)
    z=(vol-roll.mean())/roll.std(ddof=0).replace(0,float("nan"))
    print("LOOKBACK START",n,str(z.first_valid_index()))
    for model,threshold,rule,quiet in models:
        ss=[s.index.get_loc(x) for x in ww.loc[z.reindex(ww.index)>=threshold,"last_session"]]
        ee=[i for k,i in enumerate(ss) if k==0 or i-ss[k-1]>quiet]
        cond=rules_short[rule]
        for i in ee:
            t=next((t for t in range(i,min(i+21,len(q))) if bool(cond.iloc[t])),None)
            row=short_record(threshold,rule,i,t,quiet)
            row.update(lookback=n,model=model,z=float(z.loc[ww.index[ww.last_session==q.index[i]][0]]))
            early.append(row)
er=pd.DataFrame(early)
er.to_csv(out/"SOXL_VIX_lookback_events.csv",index=False)
est=[]
for (n,model),a in er.groupby(["lookback","model"]):
    for period,lo,hi in (("early","2010-03-11","2013-12-31"),("common","2014-01-01","2026-12-01"),("all","2010-03-11","2026-12-01")):
        aa=a[(a.event>=lo)&(a.event<=hi)]
        for h in horizons:
            valid=aa.dropna(subset=[f"ret{h}"])
            x=valid[f"ret{h}"]
            est.append(dict(lookback=n,model=model,period=period,horizon=h,events=len(aa),n=len(x),mean=x.mean(),median=x.median(),win=(x>0).mean(),mae=valid[f"mae{h}"].mean(),worst=valid[f"mae{h}"].min()))
es=pd.DataFrame(est)
es.to_csv(out/"SOXL_VIX_lookback_summary.csv",index=False)
print("LOOKBACK EARLY EVENTS")
print(er[er.event<"2014-01-01"].to_string(index=False))
print("LOOKBACK COMMON SUMMARY")
print(es[(es.period=="common")&(es.horizon==20)].to_string(index=False))
print("LOOKBACK ALL SUMMARY")
print(es[(es.period=="all")].to_string(index=False))

# Frozen final candidates. Compare on shared eligibility calendar, no parameter search.
# A and B preserve the original 60-session quiet period and 20-session confirmation window.
# Combined signals are causal; a 20-session match means both confirmations observed,
# never backdate the trade to the earlier signal. Common 60-day entry cooldown
# is applied to all five models separately, with original singles also reported.
from bisect import bisect_left
vol26=ww.Volume.loc[first_full:]
r26=vol26.rolling(26,min_periods=26)
z26=(vol26-r26.mean())/r26.std(ddof=0).replace(0,float("nan"))
z200=ww.tv_z_200
shared=s.index.get_loc(ww.loc[z200.notna(),"last_session"].iloc[0])
def candidate_events(z,threshold,lag):
    ss=[s.index.get_loc(x) for x in ww.loc[z.reindex(ww.index)>=threshold,"last_session"]]
    ee=[i for k,i in enumerate(ss) if k==0 or i-ss[k-1]>60]
    cond=q.vix<q.vix.shift(lag)
    return [(i,next((t for t in range(i,min(i+21,len(q))) if bool(cond.iloc[t])),None)) for i in ee]
ae=candidate_events(z26,3,5)
be=candidate_events(z200,4,10)
aa=sorted({t for i,t in ae if t is not None})
bb=sorted({t for i,t in be if t is not None})
aset,bset=set(aa),set(bb)
both=set()
ordered=set()
for t in sorted(aset|bset):
    if t in aset and any(t-20<=u<=t for u in bb): both.add(t)
    if t in bset and any(t-20<=u<=t for u in aa):
        both.add(t); ordered.add(t)
raw={"A_26W":aa,"B_200W":bb,"C_OR":sorted(aset|bset),"D_BOTH_20D":sorted(both),"E_A_then_B_20D":sorted(ordered)}
# Exact same day intersection is supplemental, not a replacement for D.
raw["D_exact_day"]=sorted(aset&bset)
def cooldown(seq,gap=60):
    result=[]
    for t in sorted(set(seq)):
        if not result or t-result[-1]>gap: result.append(t)
    return result
final_rows=[]
for name,seq in raw.items():
    for scope,start in (("common",shared),("all_available",0)):
        eligible=[t for t in seq if t>=start]
        for t in cooldown(eligible):
            row=short_record(0,name,t,t,60)
            row["scope"]=scope
            row["model"]=name
            row["A_recent"]=any(t-20<=u<=t for u in aa)
            row["B_recent"]=any(t-20<=u<=t for u in bb)
            # Ex-post local close trough within +/-20 sessions, complete only.
            if t+20<len(q):
                local=q.sox.iloc[max(0,t-20):t+21].idxmin()
                row["signal_minus_trough_days"]=t-q.index.get_loc(local)
            final_rows.append(row)
fr=pd.DataFrame(final_rows)
fr.to_csv(out/"SOXL_VIX_final_candidates_events.csv",index=False)
fs=[]
for (scope,model),a in fr.groupby(["scope","model"]):
    for period,lo,hi in (("all","2010-03-11","9999-12-31"),("early","2010-03-11","2013-12-31"),("2014_2021","2014-01-01","2021-12-31"),("2022_2026","2022-01-01","9999-12-31")):
        aa1=a[(a.signal>=lo)&(a.signal<=hi)]
        for h in horizons:
            valid=aa1.dropna(subset=[f"ret{h}"]); x=valid[f"ret{h}"]
            fs.append(dict(scope=scope,model=model,period=period,horizon=h,signals=len(aa1),n=len(x),mean=x.mean(),median=x.median(),win=(x>0).mean(),mae=valid[f"mae{h}"].mean(),worst=valid[f"mae{h}"].min(),trough_lag=valid.signal_minus_trough_days.median()))
fstats=pd.DataFrame(fs)
fstats.to_csv(out/"SOXL_VIX_final_candidates_summary.csv",index=False)
print("FINAL COMMON COMPARISON")
print(fstats[(fstats.scope=="common")&(fstats.period=="all")].to_string(index=False))
print("FINAL ALL AVAILABLE COMPARISON")
print(fstats[(fstats.scope=="all_available")&(fstats.period=="all")].to_string(index=False))
print("FINAL PERIOD COMPARISON")
print(fstats[(fstats.scope=="common")&(fstats.period!="all")&(fstats.horizon==20)].to_string(index=False))
print("FINAL ALL EVENTS")
print(fr[fr.scope=="common"].to_string(index=False))
print("FINAL LIVE")
print("latest weekly",ww.index[-1], "z26",z26.iloc[-1],"z200",z200.iloc[-1])
for label,ev in (("A",ae),("B",be)):
    print(label,"recent episodes",[(str(q.index[i].date()),str(q.index[t].date()) if t is not None else None) for i,t in ev if i>=len(q)-100])
for name,seq in raw.items():
    print(name,"recent raw", [str(q.index[t].date()) for t in seq if t>=len(q)-100],"recent eligible",[str(q.index[t].date()) for t in cooldown([u for u in seq if u>=shared]) if t>=len(q)-100])
print("FINAL LIMITATION: retrospective candidates; calendar split is not true untouched forward validation.")
