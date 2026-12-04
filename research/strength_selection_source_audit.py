"""V6 controlled high-distance sweep, fixed V30, research only."""
import json,pathlib,numpy as np,pandas as pd
P=pathlib.Path("data")
def read(p):return json.loads(p.read_text())
heat=read(P/"heatmap.json")
ids=sorted({str(s["ticker"]) for g in heat["sectors"] for s in g["stocks"]})
idx=pd.Series({r["date"]:r["index"] for r in read(P/"market_monitor.json")["raw"] if r.get("index")}).sort_index()
dates=idx.index
import os,sys
mode="official_heat"
if mode!="legacy":
 dates=dates[(dates>="2024-11-01")&(dates<="2026-12-02")]
 idx=idx.reindex(dates)
series={x:{} for x in ("close","open","high","low","volume")}
markets={};coverage=[]
if mode=="legacy":
 for k in ids:
  p=P/"daily_k"/(k+".json")
  if not p.exists():continue
  j=read(p);b=pd.DataFrame(j["bars"]).drop_duplicates("time",keep="last").set_index("time").sort_index()
  markets[k]=j.get("market");coverage.append({"ticker":k,"bars":len(b),"first":b.index[0],"last":b.index[-1]})
  for x in series:series[x][k]=pd.to_numeric(b[x],errors="coerce").reindex(dates)
else:
 records=[]
 for d in dates:
  for market in ("twse","tpex"):
   p=pathlib.Path("research_market_cache")/(d+"_"+market+".json")
   j=read(p)
   if j["date"]!=d or j["market"]!=market:raise RuntimeError("cache identity mismatch")
   for k,v in j["stocks"].items():
    if mode=="official_heat" and k not in ids:continue
    records.append((d,k,market,*[v[x] for x in series]))
 df0=pd.DataFrame(records,columns=["date","ticker","market",*series])
 print("MARKET COVERAGE",mode,"unique",df0.ticker.nunique(),"markets",df0.groupby("market").ticker.nunique().to_dict(),"rows",len(df0),flush=True)
 print("DAILY COVERAGE",df0.groupby(["date","market"]).size().groupby("market").agg(["min","median","max"]).to_string(),flush=True)
 if df0.duplicated(["date","ticker"]).any():raise RuntimeError("duplicate same-day market identity")
 for k,g in df0.groupby("ticker",sort=True):
  g=g.set_index("date").sort_index();markets[k]=g.market.iloc[-1]
  for x in series:series[x][k]=g[x].reindex(dates)
 del df0,records

official={x:pd.DataFrame(series[x],index=dates).where(lambda x:x>0) for x in series}
legacy={x:{} for x in series}
for k in ids:
 p=P/"daily_k"/(k+".json")
 if not p.exists():continue
 j=read(p);b=pd.DataFrame(j["bars"]).drop_duplicates("time",keep="last").set_index("time").sort_index()
 for x in legacy:legacy[x][k]=pd.to_numeric(b[x],errors="coerce").reindex(dates)
legacy={x:pd.DataFrame(legacy[x],index=dates).reindex(columns=official[x].columns).where(lambda x:x>0) for x in legacy}
out=pathlib.Path("selection_audit");out.mkdir(exist_ok=True)
for x in official:
 a,b=official[x],legacy[x];both=a.notna()&b.notna();diff=both&~np.isclose(a,b,rtol=1e-6,atol=1e-6)
 print("FIELD",x,"official_only",int((a.notna()&b.isna()).sum().sum()),"legacy_only",int((b.notna()&a.isna()).sum().sum()),"both",int(both.sum().sum()),"different",int(diff.sum().sum()),flush=True)
 z=pd.concat([a.stack().rename("official"),b.stack().rename("legacy")],axis=1)
 z=z[(z.official.isna()!=z.legacy.isna())|(~np.isclose(z.official,z.legacy,rtol=1e-6,atol=1e-6)&z.official.notna()&z.legacy.notna())]
 z.to_csv(out/(x+"_diff.csv"));print(z.head(8).to_string(),flush=True)
 print("TOP_DIFF_TICKERS",x,diff.sum().sort_values(ascending=False).head(12).to_dict(),flush=True)
# reuse original simulator, changing only input matrices; log portfolio and fills
src=pathlib.Path("research/strength_selection_cost_v7.py").read_text()
audit_engine_source=src[src.index("C,O,H,L,V="):src.index("for start,end in periods:\n for policy")]
audit_engine_source=audit_engine_source.replace('for name,sc in [("pure5",r5.where(ok)),("composite",score)]:','for name,sc in []:') if False else audit_engine_source
# inject per-day ledger in original run
audit_engine_source=audit_engine_source.replace("equity=cash+sum(q*marks[k] for k,q in hold.items())","equity=cash+sum(q*marks[k] for k,q in hold.items()); sold=[]; bought=[]")
audit_engine_source=audit_engine_source.replace("amt=hold.pop(k)*marks.pop(k);net=sell(amt)","amt=hold.pop(k)*marks.pop(k);sold.append((ks[k],float(os[i,k]),float(amt)));net=sell(amt)")
audit_engine_source=audit_engine_source.replace("op=os[i,k];hold[k]","op=os[i,k];bought.append((ks[k],float(op),float(spent)));hold[k]")
audit_engine_source=audit_engine_source.replace("  prev=e\n","  audit.append(dict(date=d,nav=nav,cash=cash,top='|'.join(ks[k] for k in top),held='|'.join(sorted(ks[k] for k in hold)),desired='|'.join(sorted(ks[k] for k in desired)),sold=json.dumps(sold),bought=json.dumps(bought),valid=int(valid[sig].sum()),cost=costs));prev=e\n")
audit_engine_source=audit_engine_source.replace('out=pathlib.Path("selection_cost_output")/mode;out.mkdir(parents=True,exist_ok=True)','tmpout=pathlib.Path("selection_cost_output")/mode;tmpout.mkdir(parents=True,exist_ok=True)')
ledgers={}
for label in ("official","legacy","legacy_close","legacy_volume","legacy_execution","legacy_missing"):
 mode=label
 data={x:official[x].copy() for x in official}
 if label=="legacy":data=legacy
 if label=="legacy_close":data["close"]=legacy["close"].combine_first(official["close"])
 if label=="legacy_volume":data["volume"]=legacy["volume"].combine_first(official["volume"])
 if label=="legacy_execution":
  for x in ("open","high","low"):data[x]=legacy[x].combine_first(official[x])
 if label=="legacy_missing":
  for x in data:data[x]=data[x].where(legacy[x].notna())
 series=data
 audit=[]
 exec(audit_engine_source)
 run("2025-01-02","2026-12-02","composite_high0.85","resize",.28)
 d=pd.DataFrame(audit).set_index("date");ledgers[label]=d;d.to_csv(out/(label+"_ledger.csv"))
 print("REPLAY",label,results[-1],flush=True)
a,b=ledgers["official"],ledgers["legacy"]
for field in ("top","desired","held"):
 diff=a[field]!=b[field]
 print("DIVERGENCE",field,int(diff.sum()),flush=True)
 print(pd.concat([a.loc[diff,[field,"nav","valid"]].add_prefix("official_"),b.loc[diff,[field,"nav","valid"]].add_prefix("legacy_")],axis=1).head(10).to_string(),flush=True)
d=pd.DataFrame({"official_nav":a.nav,"legacy_nav":b.nav,"ratio":a.nav/b.nav,"official_held":a.held,"legacy_held":b.held})
d["ratio_change"]=d.ratio.pct_change()
print("LARGEST_DAILY_DIVERGENCE",d.loc[d.ratio_change.abs().nlargest(15).index].to_string(),flush=True)
d.to_csv(out/"nav_comparison.csv")
