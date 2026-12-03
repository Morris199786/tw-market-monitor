import pandas as pd,numpy as np,pathlib,json
p=pathlib.Path("strength_price_audit")
a,b=[pd.read_csv(p/m/"bars.csv.gz",dtype={"ticker":str}).set_index(["date","ticker"]) for m in ("legacy","official_heat")]
a,b=a.align(b,join="outer",axis=0)
print("BAR COMPARISON",flush=True)
details=[]
for k in ("open","high","low","close","volume","score"):
 x,y=a[k],b[k];both=x.notna()&y.notna();diff=both&~np.isclose(x,y,rtol=1e-8,atol=1e-8);rel=(x/y-1).abs()
 print(k,"both",both.sum(),"legacy_only",(x.notna()&y.isna()).sum(),"official_only",(y.notna()&x.isna()).sum(),"different",diff.sum(),"over1pct",(both&(rel>.01)).sum(),"over10pct",(both&(rel>.1)).sum(),flush=True)
 if k!="volume":
  z=pd.DataFrame({"legacy":x,"official":y,"relative":rel}).loc[diff].sort_values("relative",ascending=False)
  print(z.head(12).to_string(),flush=True)
  z.assign(field=k).reset_index().to_csv(p/f"diff_{k}.csv",index=False)
 else:
  ratio=(x/y)[both&(y>0)]
  print("VOLUME RATIO",ratio.quantile([0,.01,.1,.5,.9,.99,1]).to_dict(),flush=True)
  print("VOLUME EXACT SCALE",ratio.round(5).value_counts().head(12).to_dict(),flush=True)
A,B=[pd.read_csv(p/m/"daily.csv",dtype={"top":str,"hold":str}) for m in ("legacy","official_heat")]
A=A[(A.start=="2025-01-02")&(A.end=="2026-12-02")].set_index("date")
B=B[(B.start=="2025-01-02")&(B.end=="2026-12-02")].set_index("date")
d=pd.DataFrame({"legacy_nav":A.nav,"official_nav":B.nav,"legacy_top":A.top,"official_top":B.top,"legacy_hold":A.hold,"official_hold":B.hold})
d["legacy_ret"]=A.nav.pct_change().fillna(A.nav-1);d["official_ret"]=B.nav.pct_change().fillna(B.nav-1)
d["delta"]=d.legacy_ret-d.official_ret
d["nav_ratio"]=A.nav/B.nav
print("FIRST TOP MISMATCH",d[d.legacy_top!=d.official_top].head(5).to_string(),flush=True)
print("FIRST HOLD MISMATCH",d[d.legacy_hold!=d.official_hold].head(5).to_string(),flush=True)
print("LARGEST DAILY PNL DIFFERENCES",d.loc[d.delta.abs().nlargest(20).index].to_string(),flush=True)
print("YEAR END / FINAL",d.loc[["2025-12-31","2026-12-02"]].to_string(),flush=True)
print("HOLD MATCH",int((d.legacy_hold==d.official_hold).sum()),"TOP MATCH",int((d.legacy_top==d.official_top).sum()),"SESSIONS",len(d),flush=True)
d.to_csv(p/"daily_comparison.csv")
for date in d.delta.abs().nlargest(8).index:
 i=d.index.get_loc(date);prior=d.index[i-1] if i else date
 print("EVENT",date,flush=True)
 for name,df,src in [("legacy",A,a),("official",B,b)]:
  pos=json.loads(df.loc[prior,"positions"]);print(name,"prior positions",pos,flush=True)
  for k in pos:
   key=(date,k);pk=(prior,k)
   print(k,"previous",src.loc[pk,["open","close","volume"]].to_dict() if pk in src.index else None,"current",src.loc[key,["open","close","volume"]].to_dict() if key in src.index else None,flush=True)
