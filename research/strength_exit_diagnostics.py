"""V6 controlled high-distance sweep, fixed V30, research only."""
import json,pathlib,numpy as np,pandas as pd
P=pathlib.Path("data")
def read(p):return json.loads(p.read_text())
heat=read(P/"heatmap.json")
ids=sorted({str(s["ticker"]) for g in heat["sectors"] for s in g["stocks"]})
idx=pd.Series({r["date"]:r["index"] for r in read(P/"market_monitor.json")["raw"] if r.get("index")}).sort_index()
dates=idx.index
series={x:{} for x in ("close","open","high","low","volume")}
markets={}; coverage=[]
for k in ids:
 p=P/"daily_k"/(k+".json")
 if not p.exists():continue
 j=read(p);b=pd.DataFrame(j["bars"]).drop_duplicates("time",keep="last").set_index("time").sort_index()
 markets[k]=j.get("market");coverage.append({"ticker":k,"bars":len(b),"first":b.index[0],"last":b.index[-1]})
 for x in series:series[x][k]=pd.to_numeric(b[x],errors="coerce").reindex(dates)
C,O,H,L,V=[pd.DataFrame(series[x],index=dates).where(lambda x:x>0) for x in series]
# Do not silently adjust corporate actions; flag >22% close discontinuities and report sensitivity.
jump=C.pct_change(fill_method=None).abs().gt(.22)
daily=C.pct_change(fill_method=None).mask(jump)
# Use official TWSE; OTC equal-weight peer proxy only if official series unavailable.
B=pd.DataFrame(index=dates)
B["twse"]=idx
for m in set(markets.values())-{"twse"}:
 B[m]=(1+daily[[k for k in C if markets[k]==m]].mean(axis=1)).cumprod()
def rel(a,b):
 x=C.shift(a)/C.shift(b)-1
 for m in B:
  cols=[k for k in C if markets[k]==m]
  x[cols]=(1+x[cols]).div(B[m].shift(a)/B[m].shift(b),axis=0)-1
 return x
def rank(x):return x.rank(axis=1,pct=True,method="average")
r5=C/C.shift(5)-1;r10=C/C.shift(10)-1;r20=C/C.shift(20)-1
short=(rank(rel(0,5))+rank(rel(5,10)))/2
mid=(rank(rel(10,20))+rank(rel(20,60)))/2
base=(short+mid)/2
eff=(C-C.shift(20))/C.diff().abs().rolling(20,min_periods=18).sum().replace(0,np.nan)
ma=C.rolling(60,min_periods=55).mean()
stable=(rank(eff)+rank(ma/ma.shift(10)-1)+rank(C/C.rolling(20,min_periods=18).max()-1))/3
bias=C/C.rolling(20,min_periods=18).mean()-1
old=.25*r5+.35*r10+.4*r20
gate=r5.gt((idx/idx.shift(5)-1).clip(lower=0),axis=0)&r10.gt((idx/idx.shift(10)-1).clip(lower=0),axis=0)&r20.gt((idx/idx.shift(20)-1).clip(lower=0),axis=0)&(C/C.rolling(21,min_periods=19).max()>=.95)
vol=rank(V.rolling(5,min_periods=4).mean()/V.rolling(20,min_periods=18).mean())


# V5: fixed candidate models, factorial gate test, variable-size baskets.
locked=(H-L).abs().le(.00001)&(O/C.shift(1)-1).ge(.09)
ok=C.rolling(21,min_periods=21).count().eq(21)&V.rolling(20,min_periods=18).count().ge(18)&old.notna()&vol.notna()&~jump.rolling(21,min_periods=1).max().gt(0)
b5=idx/idx.shift(5)-1;b10=idx/idx.shift(10)-1;b20=idx/idx.shift(20)-1
p5=r5.gt(b5.clip(lower=0),axis=0);p10=r10.gt(b10.clip(lower=0),axis=0);p20=r20.gt(b20.clip(lower=0),axis=0)
e5=r5.gt(b5,axis=0);e10=r10.gt(b10,axis=0);e20=r20.gt(b20,axis=0)
near=C/C.rolling(21,min_periods=21).max()

# Continuous portfolio: retain shares of continuing members, sell departures at next open,
# allocate available cash to new members. No fees/tax, no borrowing.
u=ok&p5&p10&p20&(near>=.90)
score=.7*rank(old.where(u))+.3*rank(vol.where(u))
orders={d:score.loc[d].dropna().sort_values(ascending=False,kind="stable").index.tolist() for d in dates}


out=pathlib.Path("strength_exit_diagnostics_output");out.mkdir(exist_ok=True)
from decimal import Decimal, ROUND_FLOOR
# use exact original prices and rank engine, vectorize lookup only
cs,os,hs,ls=[x.to_numpy() for x in (C,O,H,L)]
ks=list(C.columns);ki={k:j for j,k in enumerate(ks)}
scores=score.to_numpy();eligible=u.to_numpy()
ma5=C.rolling(5).mean().to_numpy();ma10=C.rolling(10).mean().to_numpy()
rr=[x.to_numpy() for x in (r5,r10,r20)]; pp=[x.to_numpy() for x in (p5,p10,p20)]
ng=near.to_numpy();rawjump=jump.to_numpy();valid=ok.to_numpy()
vr=(V.rolling(5,min_periods=4).mean()/V.rolling(20,min_periods=18).mean()).to_numpy()
ordr=[list(map(ki.get,orders[d])) for d in dates]
ranks=np.full(cs.shape,9999,dtype=int)
for i,oo in enumerate(ordr):
 for rankpos,k in enumerate(oo,1):ranks[i,k]=rankpos
buyok=np.isfinite(os);sellok=buyok.copy()
for i in range(1,len(dates)):
 for k in range(len(ks)):
  prev=cs[i-1,k];op=os[i,k]
  if not np.isfinite(prev) or not np.isfinite(op):continue
  upper=Decimal(str(prev))*Decimal("1.1")
  tick=Decimal("0.01" if upper<10 else "0.05" if upper<50 else "0.1" if upper<100 else "0.5" if upper<500 else "1" if upper<1000 else "5")
  limit=float((upper/tick).to_integral_value(rounding=ROUND_FLOOR)*tick)
  if op>=limit-1e-7:buyok[i,k]=False
  if np.isfinite(hs[i,k]) and np.isfinite(ls[i,k]) and abs(hs[i,k]-ls[i,k])<1e-8:
   if op/prev-1>=.09:buyok[i,k]=False
   if op/prev-1<=-.09:sellok[i,k]=False
periods=[("2025-01-02","2025-12-31"),("2026-01-01","2026-12-02"),("2025-01-02","2026-12-02")]
configs=[("base",0)]
configs += [(f"gap_{x}",x) for x in (1,2.5,5,7.5,10,15)]
configs += [(f"confirm_{x}",x) for x in (2,3,4)]
configs += [(f"rank{b}_confirm{d}",(b,d)) for b in (7,10,15) for d in (2,3)]
configs += [(f"ma{m}_rank{b}",(m,b)) for m in (5,10) for b in (7,10,15)]
configs += [(f"ma{m}_grace{d}",(m,d)) for m in (5,10) for d in (1,2,3)]
configs += [(f"near_{x}",x) for x in (.92,.95,.97,.99)]
configs += [(f"mom_{x}",x) for x in (0,.01,.02,.03)]
configs += [(f"score_drop_{x}",x) for x in (5,10,15,20)]
configs += [(f"trail_{x}",x) for x in (.03,.05,.08,.10,.15)]
configs += [(f"gap{x}_ma{m}",(x,m)) for x in (2.5,5,10) for m in (5,10)]
events=[];results=[];navrows=[]
def run(start,end,name,param):
 cash=1.;hold={};marks={};entry={};peaks={};entryscore={};streak={};navs=[];buys=sells=0;turn=0.;starti=None
 for i,d in enumerate(dates):
  if i==0 or not start<=d<=end:continue
  sig=i-1;order=ordr[sig];top=order[:5];topset=set(top)
  if starti is None:starti=i
  for k in hold:
   if np.isfinite(os[i,k]):marks[k]=os[i,k]
   if np.isfinite(cs[sig,k]):peaks[k]=max(peaks[k],cs[sig,k])
   streak[k]=0 if k in topset else streak.get(k,0)+1
  def keep(k):
   if k in topset:return True
   if name=="base":return False
   # hard eligibility gate for all modifications: only delay ranking exits, not failed filters
   if not eligible[sig,k]:return False
   r=ranks[sig,k];c=cs[sig,k]
   cutoff=scores[sig,top[-1]] if top else np.nan
   gap=(cutoff-scores[sig,k])*100
   if name.startswith("gap") and "_ma" in name:
    x,m=param;return gap<=x and c>=(ma5 if m==5 else ma10)[sig,k]
   if name.startswith("gap_"):return gap<=param
   if name.startswith("confirm_"):return streak[k]<param
   if name.startswith("rank"):b,z=param;return r<=b and streak[k]<z
   if name.startswith("ma") and "_rank" in name:
    m,b=param;return r<=b and c>=(ma5 if m==5 else ma10)[sig,k]
   if name.startswith("ma") and "_grace" in name:
    m,z=param;return streak[k]<=z and c>=(ma5 if m==5 else ma10)[sig,k]
   if name.startswith("near_"):return ng[sig,k]>=param
   if name.startswith("mom_"):return rr[0][sig,k]>=param and c>=ma5[sig,k]
   if name.startswith("score_drop_"):return scores[sig,k]*100>=entryscore[k]-param
   if name.startswith("trail_"):return c>=peaks[k]*(1-param)
   return False
  retained=[k for k in order if k in hold and keep(k)][:5]
  desired=set((retained+[k for k in order if k not in retained])[:5])
  equity=cash+sum(q*marks[k] for k,q in hold.items());exits=[];entries=[]
  for k in sorted(set(hold)-desired,key=lambda k:ks[k]):
   if not sellok[i,k]:continue
   amt=hold.pop(k)*marks.pop(k);cash+=amt;turn+=amt/equity;sells+=1
   ei,ep=entry.pop(k);peaks.pop(k);entryscore.pop(k);streak.pop(k,None)
   if name=="base":
    flags=[]
    if not valid[sig,k]:flags.append("data_or_jump")
    for x,p in zip((5,10,20),pp):
     if not p[sig,k]:flags.append("relative"+str(x))
    if not ng[sig,k]>=.9:flags.append("high_gap")
    reason="rank_only" if eligible[sig,k] else "+".join(flags) or "other"
    e={"period":start+"_"+end,"date":d,"ticker":ks[k],"reason":reason,"rank":int(ranks[sig,k]),"holding":i-ei,"realized_pct":100*(os[i,k]/ep-1),"proceeds":amt,"weight":amt/equity,"score":scores[sig,k]*100,"gap5":(scores[sig,top[-1]]-scores[sig,k])*100 if top else np.nan,"above_ma5":bool(cs[sig,k]>=ma5[sig,k]),"above_ma10":bool(cs[sig,k]>=ma10[sig,k]),"near":ng[sig,k],"vol_ratio":vr[sig,k]}
    exits.append((k,e))
  invested=sum(q*marks[k] for k,q in hold.items());target=equity/5
  requests={k:target for k in sorted(desired,key=lambda k:ks[k]) if k not in hold and buyok[i,k]}
  budget=max(0,min(cash,equity-invested));scale=min(1,budget/sum(requests.values())) if requests else 0
  for k,amt in requests.items():
   spent=amt*scale
   if spent<=1e-12:continue
   op=os[i,k];hold[k]=spent/op;marks[k]=op;cash-=spent;turn+=spent/equity;buys+=1
   entry[k]=(i,op);peaks[k]=op;entryscore[k]=scores[sig,k]*100;streak[k]=0;entries.append((k,spent))
  if name=="base":
   # Basket comparison avoids arbitrary one-to-one matching of multiple same-day exits.
   for k,e in exits:
    for h in (1,3,5,10,20):
     j=i+h-1
     if j>=len(dates) or dates[j]>end:continue
     def fwd(k):
      if not np.isfinite(cs[j,k]) or not np.isfinite(os[i,k]) or rawjump[i:j+1,k].any():return np.nan
      return 100*(cs[j,k]/os[i,k]-1)
     a=fwd(k);pairs=[(fwd(z),w) for z,w in entries];pairs=[(r,w) for r,w in pairs if np.isfinite(r)]
     b=sum(r*w for r,w in pairs)/sum(w for r,w in pairs) if pairs else np.nan
     e[f"old{h}"]=a;e[f"new{h}"]=b;e[f"delta{h}"]=b-a
    events.append(e)
  for k in hold:
   if np.isfinite(cs[i,k]):marks[k]=cs[i,k]
  nav=cash+sum(q*marks[k] for k,q in hold.items());navs.append(nav)
  if cash<-1e-9 or nav<=0:raise RuntimeError("invalid nav")
  navrows.append((start+"_"+end,name,d,nav))
 a=np.array(navs);r=np.diff(np.r_[1.,a])/np.r_[1.,a][:-1];dd=np.min(a/np.maximum.accumulate(np.r_[1.,a])[1:]-1)
 results.append(dict(period=start+"_"+end,model=name,ret=(a[-1]-1)*100,dd=dd*100,sharpe=r.mean()/r.std()*np.sqrt(252),calmar=(a[-1]**(252/len(a))-1)/abs(dd),buys=buys,sells=sells,turnover=turn))
for start,end in periods:
 for name,param in configs:run(start,end,name,param)
 print("completed",start,end,flush=True)
s=pd.DataFrame(results);s.to_csv(out/"summary.csv",index=False)
pd.DataFrame(navrows,columns=["period","model","date","nav"]).to_csv(out/"nav.csv",index=False)
e=pd.DataFrame(events);e.to_csv(out/"exits.csv",index=False)
b=s[s.model=="base"].set_index("period")
assert abs(b.loc["2025-01-02_2026-12-02","ret"]-190.964613)<1e-5,b
assert abs(b.loc["2025-01-02_2025-12-31","ret"]-110.505791)<1e-5,b
assert abs(b.loc["2026-01-01_2026-12-02","ret"]-37.674447)<1e-5,b
print("BASE VERIFIED",flush=True)
print("EXIT REASONS",flush=True)
for period in [p[0]+"_"+p[1] for p in periods[:2]]:
 x=e[e.period==period].copy()
 x["group"]=np.where(x.reason=="rank_only","rank_only","failed_filter")
 for label,z in [("all",x),*list(x.groupby("group")),*list(x.groupby("above_ma5")),*list(x.groupby("above_ma10"))]:
  print(period,label,"n",len(z),"hold",round(z.holding.mean(),3),"realized",round(z.realized_pct.mean(),3),flush=True)
  for h in (1,3,5,10,20):
   a=z[f"old{h}"];d=z[f"delta{h}"];paired=z[d.notna()]
   print(h,"old_n",a.count(),"old_avg",round(a.mean(),3),"old_win",round((a.dropna()>0).mean()*100,2),"pair_n",len(paired),"paired_old",round(paired[f"old{h}"].mean(),3),"paired_new",round(paired[f"new{h}"].mean(),3),"delta",round(d.mean(),3),"new_win",round((d.dropna()>0).mean()*100,2),flush=True)
 print("reason counts",x.reason.value_counts().to_dict(),flush=True)
 print("rank-only bands",flush=True)
 for band,z in x[x.group=="rank_only"].groupby(pd.cut(x[x.group=="rank_only"]["rank"],[5,7,10,15,30,9999]),observed=True):
  print(str(band),len(z),[(h,round(z[f"old{h}"].mean(),3),round(z[f"delta{h}"].mean(),3),int(z[f"delta{h}"].count())) for h in (1,3,5,10)],flush=True)
w=s.pivot(index="model",columns="period",values=["ret","dd","sharpe","calmar","sells"])
w.columns=[a+"_"+("25" if z.endswith("2025-12-31") else "26" if z.startswith("2026") else "all") for a,z in w.columns]
w["min_improve"]=np.minimum(w.ret_25-b.loc["2025-01-02_2025-12-31","ret"],w.ret_26-b.loc["2026-01-01_2026-12-02","ret"])
w["balanced"]=np.minimum(w.ret_25-25.736810,w.ret_26-42.427081)
w=w[["ret_25","ret_26","ret_all","dd_all","sharpe_all","calmar_all","sells_all","min_improve","balanced"]]
print("ALL MODELS",w.sort_values("min_improve",ascending=False).to_string(),flush=True)
print("LIMITATIONS: same fixed heatmap universe and raw unadjusted bars; paired daily entrants basket not causal; no fees; full-day locked sell proxy; annual resets; parameter selection in sample",flush=True)
