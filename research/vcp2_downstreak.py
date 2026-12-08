import pathlib,os,json
PERIOD="2019-2026"
START,END_DATE,WARM="2019-01-02","2026-12-02","2018-11-01"
src=pathlib.Path('scripts/rebuild_ai_m7.py').read_text()
src=src.replace('idx=pd.Series({r["date"]:r["index"] for r in read(P/"market_monitor.json")["raw"] if r.get("index")}).sort_index()','idx=pd.Series(read(pathlib.Path("m7_historical_index.json"))).sort_index()')
src=src.replace('2024-11-01',WARM).replace('needed=[dates[i-1] for i,d in enumerate(dates) if i>0 and "2025-01-02"<=d<=END]','needed=[dates[i-1] for i,d in enumerate(dates) if i>0 and "2019-01-02"<=d<=END]')
# Reject unverified corporate terms rather than inventing share ratios.
import json
ev=json.loads(pathlib.Path("evidence/event_evidence.json").read_text())
manual=json.loads(pathlib.Path("research/strength_foundation_manual_evidence.json").read_text())
import math
def valid_ratio(x):
 try:
  n=float(str(x).replace(",",""))
  return math.isfinite(n) and n>0
 except (ValueError,TypeError):
  return False
known={(x["date"],x["ticker"]) for x in manual if valid_ratio(x.get("ratio"))}
unverified=sorted({x["event"]["ticker"] for x in ev if ("reduction" in x["event"]["source"] or "par" in x["event"]["source"]) and (x["event"]["date"],x["event"]["ticker"]) not in known})
print("PROVISIONAL_EXCLUDED_RESTRUCTURES",unverified,flush=True)
src=src.replace('ids=read(pathlib.Path("research/m7_universe.json"))','ids=[k for k in read(pathlib.Path("research/m7_universe.json")) if k not in '+repr(unverified)+']')
import random
STOP_MODE=os.environ.get("STOP_MODE","next_open")
assert STOP_MODE in ("next_open","close_ideal","close_conservative")
WEAK_RULE=os.environ.get("WEAK_RULE","BASE")
OPT=os.environ.get("OPT","BASE")
assert OPT in ("BASE","TRET","TCONC","TACC","TRET_CASH","TCONC_CASH","TACC_CASH")
STAGE=os.environ.get("STAGE","early")
assert STAGE in ("early","late")
YEARS=range(2019,2023) if STAGE=="early" else range(2023,2027)
END_DATE="2022-12-30" if STAGE=="early" else "2026-12-02"
assert WEAK_RULE in ("BASE","B1","T1","T2","T3","T4","T5","T6","B1A","B1B")
CAPITAL=int(os.environ.get("CAPITAL","6000000"))
assert CAPITAL in (2000000,6000000,20000000)
B1_RULE=WEAK_RULE in ("B1","T1","T2","T3","T4","T5","T6","B1A","B1B")
B1_DAY={"T1":4,"T2":6}.get(WEAK_RULE,5)
B1_RANK={"T3":8,"T4":12}.get(WEAK_RULE,10)
B1_TRIM={"T5":1/3,"T6":2/3}.get(WEAK_RULE,.5)
BIAS_CAP=float(os.environ.get("BIAS_CAP","999"))
assert BIAS_CAP in (5,10,15,999)
DROP=0.
SEED=int(os.environ.get("SEED","0"))
POOL_IDS=sorted(set(json.loads(pathlib.Path("research/m7_universe.json").read_text()))-set(unverified))
REMOVED=sorted(random.Random(SEED).sample(POOL_IDS,int(len(POOL_IDS)*DROP)))
src=src.replace('if mode=="official_heat" and k not in ids:continue','if mode=="official_heat" and (k not in ids or k in '+repr(REMOVED)+'):continue')
print("ROBUST_POOL",DROP,SEED,len(POOL_IDS),len(REMOVED),flush=True)
marker='metrics,rows,snapshots,journal,decisions=simulate(p,'
assert marker in src
exec(compile(src[:src.index(marker)],'baseline','exec'))
N=sum(START<=d<=END_DATE for d in dates)
print('CONTINUOUS_DAYS',N,flush=True)
args=(p,"hybrid",.6,.0625,1.2,.4,55,True,True)
base=None
start=src.index('def simulate(')
stop=src.index('signals=read(',start)
fn=src[start:stop]
def replace(old,new):
 global fn
 assert fn.count(old)==1,old
 fn=fn.replace(old,new)
replace(' def sell(k, fraction=1., forced=False):',''' def lot_count(x):
  return int(np.floor(x+(.5 if rounding=="nearest" else 0)+1e-9))
 def sell(k, fraction=1., forced=False, hard_trim=False):''')
replace('  q=hold[k]*fraction;g=q*marks[k];cost=fee(g)+g*.003','''  if fraction<1-1e-10:
   wanted=hold[k]*fraction*20000
   count=int(np.ceil(wanted-1e-9)) if hard_trim else lot_count(wanted)
   q=min(hold[k],count/20000)
   if q<1e-12:return
   fraction=q/hold[k]
  else:q=hold[k]
  g=q*marks[k];cost=fee(g)+g*.003''')
# Hard-cap partial sells use ceiling, irrespective of discretionary rounding.
replace('    if sellok[i,k] and fraction>1e-10:sell(k,fraction);excluded.add(k)\n  eq=equity() if financing else opening_equity','''    if sellok[i,k] and fraction>1e-10:sell(k,fraction,hard_trim=True);excluded.add(k)
  # Enforce the cap where executable, including fees.
  for k in sorted(list(hold),key=lambda k:(ranks[sig,k],ks[k]),reverse=True):
   if mv()<=2.5*equity()+1e-10:break
   if not sellok[i,k]:continue
   need=max(0,(mv()-2.5*equity())/(marks[k]*(1-2.5*.003399)))
   sell(k,min(1.,np.ceil(need*20000-1e-9)/20000/hold[k]),hard_trim=True)
   excluded.add(k)
  eq=equity() if financing else opening_equity''')
replace('   cost=fee(g);q=g/os[i,k];payment=g*(1-financing)+cost','''   px=os[i,k]
   unit=px/20000
   lots=lot_count(g/unit)
   cap_room=max(0,(2.5*equity()-mv())/(1+2.5*.000399)) if hard_cap else float("inf")
   lots=min(lots,int(np.floor(cap_room/unit+1e-9))) if hard_cap else lots
   while lots>0 and (lots*unit*(1-financing)+fee(lots*unit)>cash+1e-10 or (hard_cap and mv()+lots*unit>2.5*(equity()-fee(lots*unit))+1e-10)):
    lots-=1
   if lots<=0:continue
   q=lots/20000;g=q*px;cost=fee(g);payment=g*(1-financing)+cost''')

margin_fn=fn
fn=src[src.index('def simulate('):src.index('signals=read(',src.index('def simulate('))]
def replace(old,new):
 global fn
 assert fn.count(old)==1,old
 fn=fn.replace(old,new)
# Use a single-share trading unit, never fictional fractional shares.
replace('  q=hold[k]*fraction;g=q*marks[k];cost=fee(g)+g*.003','''  if fraction<1-1e-10:
   q=min(hold[k],np.floor(hold[k]*fraction*20000000+1e-9)/20000000)
   if q<=0:return
   fraction=q/hold[k]
  else:q=hold[k]
  g=q*marks[k];cost=fee(g)+g*.003''')
# Use actual post-sale equity, as in the financed M7; limit spending to cash including fees.
replace('  eq=equity() if financing else opening_equity','  eq=equity()')
replace('   cost=fee(g);q=g/os[i,k];payment=g*(1-financing)+cost','''   px=os[i,k]
   shares=int(np.floor(g/px*20000000+1e-9))
   while shares>0 and shares*px/20000000+fee(shares*px/20000000)>cash+1e-12:shares-=1
   if shares<=0:continue
   q=shares/20000000;g=q*px;cost=fee(g);payment=g+cost''')
# Preserve corporate-action price mark adjustment with or without financing.
replace('    if financing:marks[k]/=ev["ratio"]','    marks[k]/=ev["ratio"]')

cash_fn=fn
def risk_profile(trigger,release,floor,warning,warning_floor,recovery,confirm=3,delta_days=0,delta_trigger=0,delta_cut=0):
 arr=[];active=False;good=0;prev=1.;scores=[]
 for d in dates:
  if d not in signals:arr.append(prev);continue
  score=signals[d]["score"];scores.append(score)
  if score>=trigger:active=True;good=0
  elif active:
   good=good+1 if score<release else 0
   if good>=confirm:active=False
  if active:goal=floor
  elif warning is None:goal=1.
  else:goal=1-(1-warning_floor)*float(np.clip((score-warning)/(trigger-warning),0,1))
  if not active and delta_days and len(scores)>delta_days and score>=40 and score-scores[-1-delta_days]>=delta_trigger:goal=min(goal,1-delta_cut)
  prev=min(goal,prev+recovery) if goal>prev else goal
  arr.append(prev)
 return arr

results={}
# All selection features available by signal-day close; original eligibility stays fixed.
daily=C.pct_change(fill_method=None)
rng=(H-L).replace(0,np.nan)
clv=((rawC-L)/rng).clip(0,1)
wick=((H-np.maximum(O,rawC))/rng).clip(0,1)
pos=daily.gt(0).where(daily.notna())
neg=daily.lt(0).where(daily.notna())
upvol=V.where(daily>0,0).where(daily.notna())
dnvol=V.where(daily<0,0).where(daily.notna())
vratio=upvol.rolling(10,min_periods=10).sum()/(upvol+dnvol).rolling(10,min_periods=10).sum().replace(0,np.nan)
gain=daily.clip(lower=0)
concentration=gain.rolling(20,min_periods=20).max()/gain.rolling(20,min_periods=20).sum().replace(0,np.nan)
ma20df=C.rolling(20,min_periods=20).mean()
features={
 "up10":pos.rolling(10,min_periods=10).mean(),
 "up20":pos.rolling(20,min_periods=20).mean(),
 "concentration":-concentration,
 "segment":np.minimum(np.minimum(C/C.shift(5)-1,C.shift(5)/C.shift(10)-1),C.shift(10)/C.shift(15)-1),
 "drawdown":(C/C.rolling(20,min_periods=20).max()-1).rolling(5,min_periods=5).min(),
 "closepos":clv,
 "closepos3":clv.rolling(3,min_periods=2).mean(),
 "wick3":-wick.rolling(3,min_periods=2).mean(),
 "volumequality":vratio,
 "signedvolume":((2*clv-1)*V).rolling(5,min_periods=4).sum()/V.rolling(5,min_periods=4).sum().replace(0,np.nan),
 "slope20":ma20df/ma20df.shift(5)-1,
 "eff20":eff,
 "downvol":-daily.clip(upper=0).rolling(20,min_periods=20).std(),
 "accel":-(r5-(C.shift(5)/C.shift(10)-1)),
}
fr={k:rank(v.where(uu)).fillna(.5) for k,v in features.items()}
fr["composite"]=(fr["up20"]+fr["concentration"]+fr["closepos3"]+fr["volumequality"]+fr["slope20"])/5
quality_arrays={k:v.to_numpy() for k,v in features.items()}
base_orders,base_ranks,*base_tail=variants["J1"]
selection={"BASE":(base_orders,base_ranks)}
def build_order(label,scores):
 arr=scores.where(uu).to_numpy()
 orders0=[];ranks0=np.full(cs.shape,9999,dtype=np.int16)
 for i,row in enumerate(arr):
  eligible0=np.flatnonzero(np.isfinite(row))
  ordered=eligible0[np.argsort(-row[eligible0],kind="stable")].tolist()
  orders0.append(ordered)
  for j,k in enumerate(ordered,1):ranks0[i,k]=j
 selection[label]=(orders0,ranks0)
for key in ("volumequality","slope20","closepos3","wick3","eff20","concentration","signedvolume","composite"):
 for w in (.025,.05,.075,.10,.15,.20):
  build_order(f"Q_{key}_{w*100:g}",(1-w)*sc+w*fr[key])
weak=(fr["volumequality"]<.25).astype(int)+(fr["closepos3"]<.25).astype(int)+(fr["slope20"]<.25).astype(int)
for threshold in (1,2,3):
 for penalty in (.025,.05,.10,.20):
  build_order(f"P{threshold}_{penalty*100:g}",sc-penalty*(weak>=threshold))
for cutoff in (.15,.25,.35):
 for penalty in (.05,.10,.20):
  weak2=(fr["volumequality"]<cutoff).astype(int)+(fr["closepos3"]<cutoff).astype(int)+(fr["slope20"]<cutoff).astype(int)
  build_order(f"COUNT{cutoff*100:g}_{penalty*100:g}",sc-penalty*weak2/3)
# Price experiments use open-planned orders, no use of intraday information to allocate funds or choose names.
# Fixed prior-reference limit, known before the opening auction.
limit_offsets=[-5,-4,-3,-2.5,-2,-1.5,-1,-.5,0,.5,1,1.5,2,2.5,3,3.5,4,5,6,7,8,9]
price_cases=[f"H{x:g}" for x in limit_offsets]
robust_cases=["BASE","Q_volumequality_10"]
# Windows and weights fixed before replay; risk score is signal-day known.
risk_series=pd.Series({d:signals[d]["score"] for d in dates if d in signals}).reindex(C.index)
for win in (5,10,15,20):
 vr=upvol.rolling(win,min_periods=win).sum()/(upvol+dnvol).rolling(win,min_periods=win).sum().replace(0,np.nan)
 qr=rank(vr.where(uu)).fillna(.5)
 for weight in (.025,.05,.075,.10,.125,.15):
  name=f"V{win}_{weight*100:g}"
  build_order(name,(1-weight)*sc+weight*qr)
  robust_cases.append(name)
 # Penalize only poor directional volume; strong stocks keep original ordering.
 for cutoff in (.25,.40):
  for penalty in (.025,.05):
   name=f"VP{win}_{cutoff*100:g}_{penalty*100:g}"
   build_order(name,sc-penalty*(qr<cutoff))
   robust_cases.append(name)
 for risk_cut in (40,55,70):
  name=f"VR{win}_{risk_cut}"
  w=(risk_series>=risk_cut).astype(float)*.10
  build_order(name,sc.mul(1-w,axis=0)+qr.mul(w,axis=0))
  robust_cases.append(name)

# Hard gates apply to new entries only, never change the original hold/sell rules.
gate_cases=["BASE","Q_volumequality_10"]
gate_masks={}
for win in (5,10,20):
 vr=upvol.rolling(win,min_periods=win).sum()/(upvol+dnvol).rolling(win,min_periods=win).sum().replace(0,np.nan)
 for vcut in (.60,.70,.80):
  bad=vr.lt(vcut)
  for name,mask in (("V",bad),("VW",bad & (wick.rolling(3,min_periods=2).mean()>.25)),("VC",bad & (clv.rolling(3,min_periods=2).mean()<.60)),("VR",bad & pd.DataFrame(np.broadcast_to((risk_series>=55).to_numpy()[:,None],C.shape),index=C.index,columns=C.columns))):
   label=f"G{win}_{int(vcut*100)}_{name}"
   gate_masks[label]=mask.fillna(False).to_numpy()
   gate_cases.append(label)
for cut in (.25,.35):
 for count in (2,3):
  weak=((fr["volumequality"]<cut).astype(int)+(fr["closepos3"]<cut).astype(int)+(fr["slope20"]<cut).astype(int)+(fr["concentration"]<cut).astype(int))
  label=f"GC{int(cut*100)}_{count}"
  gate_masks[label]=(weak>=count).to_numpy()
  gate_cases.append(label)
# Signal-day features only. Current heatmap sectors are a retrospective proxy, not historical membership.
rankdf=pd.DataFrame(base_ranks,index=C.index,columns=C.columns)
top5=rankdf.le(5).astype(float)
top10=rankdf.le(10).astype(float)
extra_features={}
for win in (5,10,20):
 extra_features[f"bias{win}"]=C/C.rolling(win,min_periods=win).mean()-1
extra_features["rankjump3"]=rankdf.shift(3).clip(upper=50)-rankdf.clip(upper=50)
extra_features["rankjump5"]=rankdf.shift(5).clip(upper=50)-rankdf.clip(upper=50)
extra_features["top5days5"]=top5.rolling(5,min_periods=5).sum()
extra_features["top10days5"]=top10.rolling(5,min_periods=5).sum()
extra_features["top10days10"]=top10.rolling(10,min_periods=10).sum()
# Multi-membership peer groups: require at least three OTHER quoted peers, average across available groups.
sector_groups=[]
for g in heat.get("sectors",[]):
 cols=sorted({str(t["ticker"]) for t in g.get("stocks",[]) if str(t["ticker"]) in C.columns})
 if len(cols)>=4:sector_groups.append(cols)
for win in (5,10,20):
 ret=C/C.shift(win)-1
 ps=pd.DataFrame(0.,index=C.index,columns=C.columns);pn=ps.copy()
 bs=ps.copy();bn=ps.copy()
 for cols in sector_groups:
  z=ret[cols];cnt=z.notna().sum(axis=1)
  for k in cols:
   n=cnt-z[k].notna().astype(int)
   peer=(z.sum(axis=1)-z[k].fillna(0))/n.where(n>=3)
   breadth=(z.gt(0).sum(axis=1)-z[k].gt(0).astype(int))/n.where(n>=3)
   ps[k]+=peer.fillna(0);pn[k]+=peer.notna().astype(int)
   bs[k]+=breadth.fillna(0);bn[k]+=breadth.notna().astype(int)
 extra_features[f"peerret{win}"]=ps/pn.replace(0,np.nan)
 extra_features[f"peerbreadth{win}"]=bs/bn.replace(0,np.nan)
 extra_features[f"peerexcess{win}"]=ret-extra_features[f"peerret{win}"]
extra_features["up5"]=pos.rolling(5,min_periods=5).sum()
extra_features["gain_conc5"]=gain.rolling(5,min_periods=5).max()/gain.rolling(5,min_periods=5).sum().replace(0,np.nan)
extra_features["ret5"]=C/C.shift(5)-1
extra_features["ret20"]=C/C.shift(20)-1
quality_arrays.update({k:v.to_numpy() for k,v in extra_features.items()})
# Sector factor is retrospective and exploratory only. Missing peers get neutral rank.
factor_inputs=[extra_features["peerret10"],-extra_features["gain_conc5"],features["up10"],features["eff20"]]
factor_ranks=[rank(x.where(uu)).fillna(.5) for x in factor_inputs]
factor_ranks.append(sum(factor_ranks)/4)
# Round, interpretable thresholds fixed using early-period exploratory results only.
loss_gates={"L1":extra_features["gain_conc5"]>.5,"L2":concentration>.25,"L3":extra_features["bias10"]<.10,"L4":extra_features["bias20"]<.15,"L5":features["up10"]<.7,"L6":(clv>.7)&(clv.rolling(3,min_periods=3).mean()<.6)}
loss_gates={k:v.fillna(False).to_numpy() for k,v in loss_gates.items()}
# Multi-session trend diagnostics only, all computed as of signal close.
trend_features={}
for win in (5,10,20,60):
 delta=C.pct_change(win,fill_method=None)
 g=gain.rolling(win,min_periods=win).sum()
 trend_features[f"ret{win}"]=delta
 trend_features[f"upfrac{win}"]=pos.rolling(win,min_periods=win).mean()
 trend_features[f"conc{win}"]=gain.rolling(win,min_periods=win).max()/g.replace(0,np.nan)
 trend_features[f"eff{win}"]=delta.abs()/daily.abs().rolling(win,min_periods=win).sum().replace(0,np.nan)
 trend_features[f"dd{win}"]=C/C.rolling(win,min_periods=win).max()-1
 trend_features[f"downup{win}"]=-daily.clip(upper=0).rolling(win,min_periods=win).sum()/g.replace(0,np.nan)
trend_features["accel5"]=C/C.shift(5)-C.shift(5)/C.shift(10)
trend_features["accel10"]=C/C.shift(10)-C.shift(10)/C.shift(20)
trend_features["rank_trend5"]=rankdf.shift(5).clip(upper=50)-rankdf.clip(upper=50)
trend_features["rank_trend10"]=rankdf.shift(10).clip(upper=50)-rankdf.clip(upper=50)
trend_features["rank_mean_change"]=rankdf.shift(5).clip(upper=50).rolling(5,min_periods=5).mean()-rankdf.clip(upper=50).rolling(5,min_periods=5).mean()
for win in (20,60):
 highs=C.ge(C.rolling(win,min_periods=win).max()).where(C.notna())
 trend_features[f"highfreq{win}"]=highs.astype(float).rolling(20,min_periods=20).mean()
trend_arrays={k:v.to_numpy() for k,v in trend_features.items()}
quality_arrays.update(trend_arrays)
# Rounded thresholds chosen from early-only study, fixed across all replays.
trend_gates={"TRET":trend_features["ret10"]<.25,"TCONC":trend_features["conc10"]>.32,"TACC":trend_features["accel10"]<.20}
trend_gates={k:v.fillna(False).to_numpy() for k,v in trend_gates.items()}

for j,factor in enumerate(factor_ranks,1):
 build_order("F"+str(j),.9*sc+.1*factor)

for label,bad in [("Q1",(extra_features["up5"]<=2)&(extra_features["gain_conc5"]>.5)),("Q2",(extra_features["gain_conc5"]>.5)&(clv.rolling(3,min_periods=3).mean()<.5))]:
 gate_masks[label]=bad.fillna(False).to_numpy()

features.update(extra_features)
research_cases=["BASE","Q_volumequality_10","G20_60_VC","GC35_2"]
entry_policies={}
def passes_gate(root,k,sig,confirm):return not gate_masks[root][sig,k]
def add_gate(name,mask):
 gate_masks[name]=mask.fillna(False).to_numpy()
 research_cases.append(name)
 # preserve VC20 as a fixed base and evaluate incremental effect
 gate_masks["VC_"+name]=gate_masks["G20_60_VC"]|gate_masks[name]
 research_cases.append("VC_"+name)
for win,cuts in ((5,(.08,.12,.16)),(10,(.12,.18,.24)),(20,(.20,.30,.40))):
 for cut in cuts:
  add_gate(f"BIAS{win}_{int(cut*100)}",extra_features[f"bias{win}"]>cut)
  add_gate(f"BIASW{win}_{int(cut*100)}",(extra_features[f"bias{win}"]>cut)&(clv.rolling(3,min_periods=2).mean()<.60))
for win in (3,5):
 for cut in (15,30):
  add_gate(f"JUMP{win}_{cut}",(extra_features[f"rankjump{win}"]>=cut)&(extra_features["top10days5"]<=2))
for name in ("top5days5","top10days5","top10days10"):
 for cut in (2,3):
  add_gate(f"PERSIST_{name}_{cut}",extra_features[name]<cut)
for win in (5,10,20):
 for cut in (.35,.50):
  add_gate(f"PEER{win}_{int(cut*100)}",extra_features[f"peerbreadth{win}"]<cut)
 add_gate(f"PEERREL{win}",(extra_features[f"peerret{win}"]<0)&(extra_features[f"peerexcess{win}"]>.15))
print("SECTOR_PROXY",len(sector_groups),len(set(k for cols in sector_groups for k in cols)),flush=True)
research_cases=[prefix+root+suffix for root in ("BASE","G20_60_VC","VC_PERSIST_top10days10_2") for prefix in ("","F_") for suffix in ("","@H2.5","@H2.5_STRICT")]
allocation_audit=[]
def allocate_lots(requests,lo,refprices,cash0,room0,rankrow,fee_fn,financing,case0,record):
 # Work in gross notional, reserve at limit. Never use realized execution prices or missed fills.
 budgets={k:max(0,v*lo) for k,v in requests.items() if v*lo>1e-12 and refprices.get(k) is not None and refprices[k]>0}
 unit={k:refprices[k]*1000/initial_capital for k in budgets}
 q={k:int(np.floor(budgets[k]/unit[k]+1e-9)) for k in budgets}
 original=q.copy()
 gross_budget=min(sum(budgets.values()),max(0,room0))
 def used():return sum(q[k]*unit[k] for k in q)
 def required():return sum(q[k]*unit[k]*(1-financing)+fee_fn(q[k]*unit[k]) for k in q if q[k]>0)
 # Ensure rounded plan stays within reserved gross and cash limits.
 assert used()<=gross_budget+1e-8
 assert required()<=cash0+1e-8
 before=used()
 mode=case0.split("_")[-1]
 cap=float(re.search(r"(\d+)$",mode).group(1))/100 if re.search(r"(\d+)$",mode) else 1.25
 if mode.startswith(("RANK","BAL","ZERO")):
  maxlots={k:max(q[k],int(np.floor(budgets[k]*cap/unit[k]+1e-9))) for k in q}
  # ZERO gives unfilled core names first chance, then balances relative allocation.
  while True:
   eligible=[k for k in q if q[k]<maxlots[k] and used()+unit[k]<=gross_budget+1e-10 and required()+unit[k]*(1-financing)+fee_fn((q[k]+1)*unit[k])-fee_fn(q[k]*unit[k])<=cash0+1e-10]
   if not eligible:break
   if mode.startswith("RANK"):key=lambda k:(rankrow[k],k)
   elif mode.startswith("ZERO"):key=lambda k:(q[k]>0,q[k]*unit[k]/budgets[k],rankrow[k],k)
   else:key=lambda k:(q[k]*unit[k]/budgets[k],rankrow[k],k)
   q[min(eligible,key=key)]+=1
 after=used()
 assert after<=gross_budget+1e-8 and required()<=cash0+1e-8
 if budgets:
  allocation_audit.append(dict(**record,config=case0,requests=len(budgets),zero_before=sum(v==0 for v in original.values()),zero_after=sum(v==0 for v in q.values()),gross_budget=gross_budget*initial_capital,floor_reserved=before*initial_capital,allocated=after*initial_capital,rounding_residual=(gross_budget-before)*initial_capital,residual_after=(gross_budget-after)*initial_capital,extra_lots=sum(q.values())-sum(original.values())))
 return {k:(n*1000,refprices[k]) for k,n in q.items() if n>0}

def parse_case(case0):
 early=case0.startswith("F_")
 if early:case0=case0[2:]
 parts=case0.split("@")
 return early,parts[0],parts[1].split("_")[0] if len(parts)>1 else "OPEN"
ma20=ma20df.to_numpy()
def close_fill(i,k):
 px=cs[i,k]
 # Conservative: exclude one-price sessions and closing limit-up, including known exchange limits.
 if not np.isfinite(px) or px<=0 or not np.isfinite(hs[i,k]) or not np.isfinite(ls[i,k]) or hs[i,k]<=ls[i,k]:return None
 lim=limits.get((dates[i],ks[k]))
 if lim and px>=lim[0]-1e-7:return None
 if not lim and np.isfinite(cs[i-1,k]):
  upper=Decimal(str(cs[i-1,k]))*Decimal("1.1")
  tick=Decimal("0.01" if upper<10 else "0.05" if upper<50 else "0.1" if upper<100 else "0.5" if upper<500 else "1" if upper<1000 else "5")
  if px>=float((upper/tick).to_integral_value(rounding=ROUND_FLOOR)*tick)-1e-7:return None
 return px
def round_limit(px):
 tick=Decimal("0.01" if px<10 else "0.05" if px<50 else "0.1" if px<100 else "0.5" if px<500 else "1" if px<1000 else "5")
 return float((Decimal(str(px))/tick).to_integral_value(rounding=ROUND_FLOOR)*tick)
def preopen_limit(i,k,mode0):
 # Use prior raw close in normal sessions; adjust reference only for effective
 # corporate actions using the ex-date adjustment factor (not future returns).
 prev=scs[i-1,k]/adjmult[i,k]
 if not np.isfinite(prev) or prev<=0:return None
 lim=round_limit(prev*(1+float(mode0[1:])/100))
 bounds=limits.get((dates[i],ks[k]))
 if bounds:
  if lim<bounds[1]-1e-8:return None
  lim=min(lim,bounds[0])
 return lim if lim>0 else None
def entry_orders(i,k,mode0):
 op=os[i,k]
 if not np.isfinite(op) or op<=0:return []
 if mode0=="OPEN":
  if not buyok[i,k]:return []
  if BIAS_CAP<999:
   # Pre-open computable price cap: p/( (sum4+p)/5 )-1 <= b.
   # Use adjusted previous closes and today's known corporate-action conversion.
   prev4=scs[i-4:i,k];b=BIAS_CAP/100
   if len(prev4)!=4 or not np.all(np.isfinite(prev4)) or not np.isfinite(adjmult[i,k]) or adjmult[i,k]<=0:return []
   limit=round_limit((1+b)*prev4.sum()/(4-b)/adjmult[i,k])
   # Only strict opening penetration, no intraday fill and no same-day replacement.
   if not np.isfinite(limit) or op>=limit-1e-8:return []
  return [(1.,op)]
 lim=preopen_limit(i,k,mode0)
 if lim is None:return []
 # Equal-at-open requires a later strict penetration to avoid assuming queue priority.
 if (op<lim-1e-8 or (weight_case.endswith("_TOUCH") and op<=lim+1e-8)) and buyok[i,k]:return [(1.,op)]
 if np.isfinite(ls[i,k]) and np.isfinite(hs[i,k]) and (ls[i,k]<lim-1e-8 or (weight_case.endswith("_TOUCH") and ls[i,k]<=lim+1e-8)) and hs[i,k]>ls[i,k]:
  return [(1.,lim)]
 return []
# Order audit across actual intended portfolio orders, including no-fill cases.
order_audit=[]
feature_rows=[]
cycle_rows=[]
def trade_stats(snap,journal):
 # Match full holding cycles; partial exits remain in the same cycle.
 active={};closed=[];byday={}
 for t in journal:byday.setdefault(t["date"],[]).append(t)
 for x in snap:
  for t in byday.get(x["date"],[]):
   k=t["ticker"]
   if t["kind"]=="buy":
    q=active.setdefault(k,dict(buy=0.,net=0.,peak=0.,trail=False,signal=dates.get_loc(t["date"])-1,entry_date=t["date"]))
    q["buy"]+=t["gross"];q["net"]-=t["gross"]+t["fee"]
   elif k in active:
    q=active[k];q["net"]+=t["gross"]-t["fee"]-t["tax"]-t["interest"]
    q["trail"]|=t.get("reason")=="trailing"
    if t["kind"]=="sell":
     ret=q["net"]/q["buy"]*100;peak=max(q["peak"],ret);closed.append((ret,q["net"],peak,q["trail"]))
     if weight_case=="BASE" and capital==6000000 and run_period=="annual":
      sig0=q["signal"];k0=ki[k]
      group="G1" if ret<0 and peak<=0 else "G2" if ret<0 else "G3" if ret<20 else "G4"
      feature_rows.append(dict(model=case,year=int(q["entry_date"][:4]),ticker=k,entry=q["entry_date"],group=group,ret=ret,net=q["net"],rank=int(base_ranks[sig0,k0]),**{name:float(v[sig0,k0]) for name,v in quality_arrays.items()}))
     if run_period=="annual":cycle_rows.append(dict(model=case,capital=capital,config=weight_case,year=int(q["entry_date"][:4]),ticker=k,entry=q["entry_date"],exit=t["date"],ret=ret,net=q["net"],peak=peak,reason=t.get("reason")))
     del active[k]
  for p in x["positions"]:
   k=p["ticker"]
   if k in active:
    q=active[k];g=p["shares"]*p["mark"]
    q["peak"]=max(q["peak"],(q["net"]+g-max(20,g*.000399)-g*.003-p["accrued"])/q["buy"]*100)
 return dict(loss5_15=sum(int(-15<=z[0]<-5) for z in closed),loss_over15=sum(int(z[0]<-15) for z in closed),loss5_15_amount=sum(max(0,-z[1]) for z in closed if -15<=z[0]<-5),never_profitable_loss=sum(int(z[0]<0 and z[2]<=0) for z in closed),closed=len(closed),wins=sum(int(z[1]>0) for z in closed),profits=sum(max(0,z[1]) for z in closed),losses=sum(max(0,-z[1]) for z in closed),giveback=sum(z[2]-z[0] for z in closed),peak20=sum(int(z[2]>=20) for z in closed),peak20low=sum(int(z[2]>=20 and z[0]<=5) for z in closed),bigwins=sum(int(z[0]>=50) for z in closed),trail_closed=sum(int(z[3]) for z in closed))
adv20=V.shift(1).rolling(20,min_periods=10).mean().to_numpy()
rounding="floor"
import re
# Fixed before examining any subgroup results. Risk uses prior-session data only.
def market_state(si,defensive,recovery):
 if defensive:return "defense"
 if recovery:return "recovery"
 score=signals[dates[si]]["score"]
 return "strong" if score<20 else "normal" if score<40 else "warning"
def market_trend(si):
 if si<5 or dates[si-5] not in signals:return "unknown"
 delta=signals[dates[si]]["score"]-signals[dates[si-5]]["score"]
 return "improving" if delta<=-5 else "worsening" if delta>=5 else "stable"
def forward_returns(i,k,px):
 # Entry open through close of trading day h. No forward data used for selection.
 out={}
 for h in (1,3,5,10,20):
  j=i+h-1
  if j<len(dates) and dates[j]<=END_DATE and dates[j][:4]==dates[i][:4] and np.isfinite(scs[j,k]) and np.isfinite(px) and px>0:
   out["f"+str(h)]=float((scs[j,k]/px-1)*100)
 return out
for model in ("M7",):
 for capital in (CAPITAL,):
  initial_capital=capital
  variant=re.sub(r"\b20000000\b",str(capital),margin_fn if model=="M7" else cash_fn)
  if model=="M7":variant=re.sub(r"\b20000\b",str(capital//1000),variant)
  # All cases share identical transaction engine and baseline data.
  def patch(code,old,new):
   assert code.count(old)==1,old
   return code.replace(old,new)
  variant=patch(variant,' cash=1.;hold=', ' cooldown={};entry_pause=-1;red_active=False;red_good=0;recovery_until=-1;extras=set();extra_buys=0;extra_turnover=0.;cash=1.;hold=')
  variant=patch(variant,'  e=profile[sig];order=ordr[sig];top=set(order[:n])', '''  e=profile[sig];order=ordr[sig];top=set(order[:n])
  score_today=signals[dates[sig]]["score"]
  if score_today>=70:
   red_active=True;red_good=0;recovery_until=-1
  elif red_active:
   red_good=red_good+1 if score_today<50 else 0
   if red_good>=3:
    red_active=False;recovery_until=i+case_window-1
  rise=e-prev
  trigger=(case_trigger=="rise" and rise>=case_threshold-1e-10) or (case_trigger=="recovery" and i<=recovery_until and not red_active and rise>1e-12) or (case_trigger=="gap" and i<=recovery_until and not red_active and e-mv()/max(equity(),1e-12)>=case_threshold-1e-10)
  if not navs:trigger=False''')
  variant=patch(variant,' for i,d in enumerate(dates):',''' # Warm up market state only; no holdings, cash flows or trades carried over.
 first=next(i for i,d in enumerate(dates) if start<=d<=end)
 prev=profile[first-2] if first>=2 else profile[0]
 for j in range(1,first):
  if dates[j-1] not in signals:continue
  sc=signals[dates[j-1]]["score"]
  if sc>=70:red_active=True;red_good=0;recovery_until=-1
  elif red_active:
   red_good=red_good+1 if sc<50 else 0
   if red_good>=3:red_active=False;recovery_until=j+case_window-1
 for i,d in enumerate(dates):''')
  variant=patch(variant,'  retained=sorted([k for k in hold if k not in stopped', '  retained=sorted([k for k in hold if k not in extras and k not in stopped')
  variant=patch(variant,'  eq=equity();opening_equity=eq', '''  core=set(desired)
  # Extra slots never displace core five; promote an extra when it enters core.
  extras-=core
  # Preserve prior S1 exactly; all variants retain the existing 15% stop and red latch.
  old_extra=set(extras)
  extras={k for k in extras if k in hold and k not in stopped and not red_active and (k in top or (valid[sig,k] and ng[sig,k]>=.775 and relmom[15][sig,k]))}
  if exit_case=="S2":extras={k for k in extras if ranks[sig,k]<=10}
  if exit_case=="S3":extras={k for k in extras if ranks[sig,k]<=15}
  if exit_case=="S4":extras={k for k in extras if np.isfinite(ma5[sig,k]) and scs[sig,k]>=ma5[sig,k]}
  if exit_case=="S5":extras={k for k in extras if np.isfinite(ma10[sig,k]) and scs[sig,k]>=ma10[sig,k]}
  if exit_case in ("S6","S6_S8") and e<prev-1e-12:
   # Release the weakest tactical positions first, only until the new target is met.
   projected=mv()-sum(hold[k]*marks[k] for k in set(hold)-(core|extras) if sellok[i,k])
   for k in sorted(extras,key=lambda k:(ranks[sig,k],ks[k]),reverse=True):
    if projected<=e*equity()+1e-12:break
    if sellok[i,k]:extras.remove(k);projected-=hold[k]*marks[k]
  if exit_case=="S7":extras={k for k in extras if score_today<70}
  if exit_case in ("S8","S6_S8"):
   # Reserve funds and exposure for normal core replacement before tactical positions.
   pending=[k for k in core if k not in hold and buyok[i,k]]
   projected=mv()-sum(hold[k]*marks[k] for k in set(hold)-(core|extras) if sellok[i,k])
   proceeds=sum(hold[k]*marks[k]*(1-.003399)-debt.get(k,0)-interest.get(k,0) for k in set(hold)-(core|extras) if sellok[i,k])
   need=len(pending)*max(0,e*equity()/n)
   for k in sorted(extras,key=lambda k:(ranks[sig,k],ks[k]),reverse=True):
    if not pending or (projected+need<=e*equity()+1e-12 and cash+proceeds>=need*(1-financing)+fee(need)):break
    if sellok[i,k]:
     extras.remove(k);g=hold[k]*marks[k];projected-=g;proceeds+=g-fee(g)-g*.003-debt.get(k,0)-interest.get(k,0)
  # S7 differs from S1 by liquidation order below, not an already redundant red exit.
  tactical_exit=old_extra-extras
  desired|=extras
  eq=equity();opening_equity=eq''')
  # Parameterized tactical release, after regular exit sales and before ordinary trims.
  variant=patch(variant,'  # optional active trimming only above target, never forced to rebalance daily otherwise','''  if exit_case=="tune":
   def release_order():
    if sell_order=="largest":return sorted(extras & set(hold),key=lambda k:(hold[k]*marks[k],ks[k]),reverse=True)
    if sell_order=="oldest":return sorted(extras & set(hold),key=lambda k:(opened[k],ks[k]))
    return sorted(extras & set(hold),key=lambda k:(ranks[sig,k],ks[k]),reverse=True)
   for k in release_order():
    if not sellok[i,k]:continue
    eq=equity()
    pending=[j for j in core if j not in hold and j not in excluded and buyok[i,j]]
    need=len(pending)*max(0,e*eq/n)*reserve_frac if use_core else 0.
    # Reserve the normal per-name gross purchase and the cash downpayment plus fees.
    gross_gap=max(0,mv()+need-e*eq) if (use_core and pending) or (use_trim and e<prev-1e-12) else 0.
    cash_gap=max(0,need*(1-financing)+fee(need)-cash) if use_core and pending else 0.
    if gross_gap<=1e-12 and cash_gap<=1e-12:break
    g=hold[k]*marks[k]
    net_per_g=max(1e-12,1-.003399-(debt.get(k,0)+interest.get(k,0))/g)
    wanted=max(gross_gap/max(1e-12,1-e*.003399),cash_gap/net_per_g)
    unit=marks[k]*(1000 if financing else 1)/initial_capital
    fraction=1. if sell_style=="full" else min(1.,np.ceil(wanted/unit-1e-9)*unit/g)
    if fraction<=1e-12:continue
    before=hold[k]
    sell(k,fraction)
    if k not in hold:extras.discard(k)
    if k not in hold or hold[k]<before-1e-12:excluded.add(k);tactical_exit.add(k)
   eq=equity()
  # optional active trimming only above target, never forced to rebalance daily otherwise''')
  variant=patch(variant,'  slots=max(0,n-len(hold))','  slots=max(0,n-len(set(hold)-extras))')
  variant=patch(variant,'   if k in desired and k not in hold and k not in excluded and buyok[i,k] and slots>0:', '   if k in core and k not in hold and k not in excluded and buyok[i,k] and slots>0:')
  variant=patch(variant,'''  if mode in ("add","hybrid_add") and e>prev+1e-12:
   for k in sorted(set(hold)&desired-excluded):
    if buyok[i,k]:requests[k]=max(0,target-hold[k]*marks[k])''','''  if trigger and case_alloc!="none":
   remaining=max(0,eq*e-mv()-sum(requests.values()))
   remaining*=case_fraction
   # Existing positions: only underweight core stocks; do not sell winners to rebalance.
   old_requests={k:max(0,target-hold[k]*marks[k]) for k in sorted((set(hold)&core)-excluded) if buyok[i,k]}
   old_requests={k:v for k,v in old_requests.items() if v>1e-12}
   # New stocks: next eligible rank, only when all core slots are filled/requested;
   # cap temporary extras at two names, each capped at normal core allocation.
   candidates=[k for k in order if k not in desired and k not in hold and k not in stopped and k not in excluded and buyok[i,k]]
   free=max(0,case_slots-len(extras)) if len((set(hold)&core)|set(requests))==n else 0
   selected=candidates[:free]
   # Equal or rank-tilted allocation of remaining gross exposure; optional single-name ceiling.
   weights=[1.]*len(selected) if case_size!="rank" else [0.6**i for i in range(len(selected))]
   sw=sum(weights)
   new_requests={k:min(remaining*w/sw,target*case_cap) for k,w in zip(selected,weights)} if sw else {}
   if case_size=="capped":new_requests={k:target*case_cap for k in selected}
   if case_size=="equal":new_requests={k:remaining/len(selected) for k in selected} if selected else {}
   groups=[old_requests] if case_alloc=="old" else [new_requests] if case_alloc=="new" else [new_requests,old_requests]
   for group in groups:
    total_group=sum(group.values())
    if total_group<=0 or remaining<=0:continue
    amt=min(remaining,total_group)
    for k,v in group.items():
     requests[k]=v*amt/total_group
    remaining-=amt''')
  variant=patch(variant,'   else:\n    buys+=1;opened[k]=i;entry[k]=os[i,k]*adjmult[i,k]', '''   else:
    if k not in core:
     extras.add(k);extra_buys+=1;extra_turnover+=g
    buys+=1;opened[k]=i;entry[k]=os[i,k]*adjmult[i,k]''')
  variant=patch(variant,' return rec,rows,snapshots,journal,decisions',' rec["extra_buys"]=extra_buys;rec["extra_buy_gross_normalized"]=extra_turnover;rec["max_names"]=max(len(x["positions"]) for x in snapshots);return rec,rows,snapshots,journal,decisions')
  variant=patch(variant,'  for k in sorted(set(hold)-desired,key=lambda k:ks[k]):','  for k in sorted(set(hold)-desired,key=lambda k:(0 if exit_case=="S7" and red_active and k in tactical_exit else 1,ks[k])):')
  variant=patch(variant,'   candidates=[k for k in order if k not in desired and k not in hold and k not in stopped and k not in excluded and buyok[i,k]]','   candidates=[k for k in order if k not in desired and k not in hold and k not in stopped and k not in excluded and (exit_case=="S1" or k not in tactical_exit) and buyok[i,k]]')
  # Retain S1 reference precisely; for the new rank/MA rules apply entry gate too.
  variant=patch(variant,'   selected=candidates[:free]', '''   if exit_case=="S2":candidates=[k for k in candidates if ranks[sig,k]<=10]
   if exit_case=="S3":candidates=[k for k in candidates if ranks[sig,k]<=15]
   if exit_case=="S4":candidates=[k for k in candidates if np.isfinite(ma5[sig,k]) and scs[sig,k]>=ma5[sig,k]]
   if exit_case=="S5":candidates=[k for k in candidates if np.isfinite(ma10[sig,k]) and scs[sig,k]>=ma10[sig,k]]
   selected=candidates[:free]''')
  # Cost changes affect actual accounting and all estimated cost formulas.
  variant=variant.replace(".003399","TOTAL_COST_RATE").replace(".000399","(0.000399*cost_mult)").replace("TOTAL_COST_RATE","(0.003+0.000399*cost_mult)")
  variant=variant.replace("max(20/"+str(capital)+",","max(20*cost_mult/"+str(capital)+",")
  variant=patch(variant,'  sig=i-1','  sig=i-1; daily_used={}')
  # Lagged ADV only. Shared buy/sell capacity per ticker per day.
  sell_anchor='  nonlocal cash,fees,sells,trims,margin_sales,broker_fees,taxes'
  variant=patch(variant,sell_anchor,sell_anchor+'''
  if participation>0:
   limit=capacity(k)
   wanted=min(hold[k]*fraction,limit)
   if wanted<hold[k]-1e-12:
    unit=(1000 if financing else 1)/initial_capital
    wanted=np.floor(wanted/unit+1e-9)*unit
   if wanted<=1e-12:return
   fraction=min(1.,wanted/hold[k])''')
  variant=patch(variant,' def mv():', ''' def capacity(k):
  if participation<=0:return float("inf")
  v=adv20[i,k]
  return max(0.,v*participation/initial_capital-daily_used.get(k,0.)) if np.isfinite(v) else 0.
 def mv():''')
  variant=patch(variant,'  cash+=g-cost-debt.get(k,0)*fraction-interest.get(k,0)*fraction','  daily_used[k]=daily_used.get(k,0.)+q\n  cash+=g-cost-debt.get(k,0)*fraction-interest.get(k,0)*fraction')
  variant=patch(variant,'   g=v*lo','   g=min(v*lo,capacity(k)*os[i,k])')
  variant=patch(variant,'   marks[k]=os[i,k];cash-=payment;fees+=cost;broker_fees+=cost','   daily_used[k]=daily_used.get(k,0.)+q\n   marks[k]=os[i,k];cash-=payment;fees+=cost;broker_fees+=cost')
  # Hard trim ceiling can round above a capped fraction: cap again at whole-lot capacity in sell.
  if model=="M7":
   variant=patch(variant,'   q=min(hold[k],count/'+str(capital//1000)+')','   q=min(hold[k],count/'+str(capital//1000)+',np.floor(capacity(k)*'+str(capital//1000)+'+1e-9)/'+str(capital//1000)+' if participation>0 else float("inf"))')
  # Instrument only: record execution phase and actual position roles without changing trades.
  variant=patch(variant,'  sig=i-1; daily_used={}','  sig=i-1; daily_used={}; phase="signal_exit"')
  variant=patch(variant,'  # Conservative broker-risk approximation:', '  phase="maintenance"\n  # Conservative broker-risk approximation:')
  variant=patch(variant,'  if exit_case=="tune":','  phase="tactical_reserve"\n  if exit_case=="tune":')
  variant=patch(variant,'  # optional active trimming only above target, never forced to rebalance daily otherwise','  phase="market_trim"\n  # optional active trimming only above target, never forced to rebalance daily otherwise')
  if model=="M7":
   variant=patch(variant,'  if hard_cap and financing and equity()>0 and mv()>2.5*equity():','  phase="exposure_cap"\n  if hard_cap and financing and equity()>0 and mv()>2.5*equity():')
  variant=patch(variant,'  for k,v in requests.items():','  phase="entry"\n  for k,v in requests.items():')
  variant=patch(variant,'forced=forced))','forced=forced,phase=phase,role="tactical" if k in extras or k in tactical_exit else "core",reason=("stop" if k in stopped else "tactical_exit" if k in tactical_exit else phase)))')
  variant=patch(variant,'interest=0))','interest=0,phase=phase,role="tactical" if k in extras else "core"))')
  variant=patch(variant,'entry_date=str(dates[opened[k]]))','entry_date=str(dates[opened[k]]),role="tactical" if k in extras else "core")')
  variant=patch(variant,'score=signals[dates[sig]]["score"],benchmark=','score=signals[dates[sig]]["score"],defensive=red_active,recovery_until=recovery_until,benchmark=')
  # Keep baseline rank/top/retention and tactical release. Rerank new names only.
  variant=patch(variant,'  stopped={k for k in hold if np.isfinite(scs[sig,k]) and scs[sig,k]<entry[k]*.85}', '''  stopped={k for k in hold if np.isfinite(scs[sig,k]) and scs[sig,k]<entry[k]*.85}
  early_on,selection_code,price_mode=parse_case(weight_case)
  early_exit={k for k in hold if early_on and i-opened[k]<=5 and np.isfinite(scs[sig,k]) and scs[sig,k]<entry[k]*.90 and scs[sig,k]<ma20[sig,k]}
  if "_E3_" in weight_case:
   cut=float(re.search(r"_E3_(\d+)",weight_case).group(1))/100
   early_exit|={k for k in hold if sig-opened[k]==3 and np.isfinite(scs[sig,k]) and scs[sig,k]<=entry[k]*(1-cut)}
  weak_trim=set()
  if B1_RULE:
   for k in hold:
    age=sig-opened[k]+1
    if not np.isfinite(scs[sig,k]) or entry[k]<=0:continue
    if B1_RULE and age==B1_DAY:
     rr=base_ranks[sig-2:sig+1,k]
     if scs[sig,k]<=entry[k] and rr[-1]>B1_RANK and rr[0]<rr[1]<rr[2]:weak_trim.add(k)
    if WEAK_RULE in ("B2","C1") and age==10:
     seq=scs[opened[k]:sig+1,k]
     if np.all(np.isfinite(seq)) and np.max(seq)<entry[k]*1.05 and scs[sig,k]<entry[k] and base_ranks[sig,k]>10:weak_trim.add(k)
  stopped|=early_exit
  if "_C5" in weight_case or "_C10" in weight_case:
   for k in early_exit:cooldown[k]=i+(10 if "_C10" in weight_case else 5)
   order=[k for k in order if cooldown.get(k,-1)<i]
  if "_WAIT" in weight_case and early_exit:entry_pause=max(entry_pause,i+int(weight_case.split("_WAIT")[1])-1)''')
  variant=patch(variant,'  desired=set((retained+[k for k in order if k not in retained and k not in stopped])[:n])','''  if selection_code in entry_policies:
   root,bound,confirm=entry_policies[selection_code]
   baseline_desired=set((retained+[k for k in order if k not in retained and k not in stopped])[:n])
   kept=retained+[k for k in order if k in hold and k in baseline_desired and k not in retained and k not in stopped]
   original_new=[k for k in order if k in baseline_desired and k not in hold and k not in stopped]
   allowed=[k for k in original_new if passes_gate(root,k,sig,confirm)]
   rejected=len(original_new)-len(allowed)
   replacements=[k for k in order if k not in baseline_desired and k not in hold and k not in stopped and passes_gate(root,k,sig,confirm)]
   # Bound number of ranks examined beyond the original desired list, not number of successful substitutes.
   raw_tail=[k for k in order if k not in baseline_desired and k not in hold and k not in stopped]
   permitted=set(raw_tail[:bound])
   allowed += [k for k in replacements if k in permitted][:rejected]
   desired=set((kept+allowed)[:n])
   # Tactical additions must not backfill a deliberately vacant core slot.
   order=[k for k in order if k in hold or passes_gate(root,k,sig,confirm)]
  elif selection_code in gate_masks:
   # Retention evaluated on original ranks and original held positions.
   baseline_desired=set((retained+[k for k in order if k not in retained and k not in stopped])[:n])
   kept=retained+[k for k in order if k in hold and k in baseline_desired and k not in retained and k not in stopped]
   entry_order=order
   original_allowed=[k for k in entry_order if k not in hold and k not in stopped and not gate_masks[selection_code][sig,k]]
   if OPT=="BASE":allowed=original_allowed
   else:
    bad=trend_gates[OPT.removesuffix("_CASH")][sig]
    if OPT.endswith("_CASH"):
     allowed=[k for k in original_allowed[:max(0,n-len(kept))] if not bad[k]]
    else:allowed=[k for k in original_allowed if not bad[k]]
   desired=set((kept+allowed)[:n])
   order=[k for k in order if k in hold or not gate_masks[selection_code][sig,k]]
  elif selection_code!="BASE":
   new_order=selection[selection_code][0][sig]
   # Preserve all incumbents that original desired rule would retain, including original-ranked extras.
   baseline_desired=set((retained+[k for k in order if k not in retained and k not in stopped])[:n])
   kept=retained+[k for k in order if k in hold and k in baseline_desired and k not in retained and k not in stopped]
   desired=set((kept+[k for k in new_order if k not in hold and k not in stopped])[:n])
   order=new_order
  else:desired=set((retained+[k for k in order if k not in retained and k not in stopped])[:n])''')
  variant=patch(variant,'reason=("stop" if k in stopped else "tactical_exit" if k in tactical_exit else phase)','reason=("early_exit" if k in early_exit else "stop" if k in stopped else "tactical_exit" if k in tactical_exit else phase)')
  # Incremental entry quality; keep original selected holdings and use already filtered order.
  variant=patch(variant,'  core=set(desired)', '''  if OPT in ("Q1","Q2"):
   bad=[k for k in desired if k not in hold and gate_masks[OPT][sig,k]]
   desired-=set(bad)
   replacements=[k for k in order if k not in desired and k not in hold and k not in stopped and not gate_masks[OPT][sig,k] and not gate_masks["G20_60_VC"][sig,k] and not gate_masks["PERSIST_top10days10_2"][sig,k]]
   desired|=set(replacements[:len(bad)])
   order=[k for k in order if k in hold or not gate_masks[OPT][sig,k]]
  if OPT in ("R1","R2") and score_today<55 and not red_active:
   outgoing=sorted((set(hold)-desired)-extras-stopped,key=lambda k:(base_ranks[sig,k],ks[k]))
   incoming=sorted(desired-set(hold),key=lambda k:(base_ranks[sig,k],ks[k]),reverse=True)
   for old,new in zip(outgoing,incoming):
    if base_ranks[sig,old]>20 or not valid[sig,old]:continue
    gap=base_ranks[sig,old]-base_ranks[sig,new]
    keep=(gap<5) if OPT=="R1" else (sig>0 and base_ranks[sig-1,old]<=base_ranks[sig-1,new])
    if keep:desired.remove(new);desired.add(old)
  core=set(desired)''')
  # Fixed staging policies. Core positions only; normal stops, tactical slots and market caps remain unchanged.
  variant=patch(variant,' cooldown={};entry_pause=', ' stage_audit=[];stage_budget={};stage_done=set();stage_adds=0;stage_trims=0;stage_add_gross=0.;stage_trim_gross=0.;cooldown={};entry_pause=')
  variant=patch(variant,'  room=max(0,eq*e-mv())', '''  released=0.
  stage_candidates=set()
  for k in sorted((set(hold)&core)-excluded,key=lambda k:ks[k]):
   age=sig-opened[k]+1
   if age not in (4,5,6) or k in stopped or not sellok[i,k] or not np.isfinite(scs[sig,k]) or entry[k]<=0:continue
   rr=base_ranks[sig-2:sig+1,k]
   if scs[sig,k]>entry[k] or rr[-1]<=10 or not rr[0]<rr[1]<rr[2]:continue
   stage_audit.append(dict(ticker=ks[k],entry_date=str(dates[opened[k]]),signal_date=str(dates[sig]),date=d,age=int(age),ranks=[int(v) for v in rr],cost_adjusted=float(entry[k]),signal_loss=float((scs[sig,k]/entry[k]-1)*100),open_adjusted=float(os[i,k]*adjmult[i,k]),gross_before=float(hold[k]*marks[k]*initial_capital),shares_before=float(hold[k]*initial_capital),risk=float(score_today),actual_trim=False,trim_shares=0.))
  if B1_RULE:
   phase="weak_partial"
   for k in sorted(weak_trim & set(hold) & core - excluded,key=lambda k:ks[k]):
    if not sellok[i,k] or k in stopped:continue
    before=hold[k]
    sell(k,B1_TRIM)
    if k in hold and hold[k]<before-1e-12:
     released+=(before-hold[k])*marks[k]
     stage_trims+=1;stage_trim_gross+=(before-hold[k])*marks[k]
     for ar in reversed(stage_audit):
      if ar["date"]!=d:break
      if ar["ticker"]==ks[k]:
       ar["actual_trim"]=True;ar["trim_shares"]=float((before-hold[k])*initial_capital);break
     excluded.add(k)
   eq=equity();target=eq*e/n
  if WEAK_RULE in ("A1","A2","A3"):
   fraction=.5 if WEAK_RULE=="A1" else 2/3
   for k in requests:
    if k not in hold and k in core:requests[k]*=fraction
   if not red_active:
    for k in sorted((set(hold)&core)-excluded,key=lambda k:(base_ranks[sig,k],ks[k])):
     key=(k,opened[k])
     if key not in stage_budget or key in stage_done or k in stopped or not buyok[i,k]:continue
     if not np.isfinite(scs[sig,k]) or scs[sig,k]<=entry[k] or base_ranks[sig,k]>10:continue
     age=sig-opened[k]+1
     confirmed=(age==5) if WEAK_RULE=="A3" else (scs[sig,k]>=entry[k]*1.05)
     if not confirmed or os[i,k]*adjmult[i,k]<=entry[k]:continue
     wanted=min(stage_budget[key]*(1-fraction),max(0,target-hold[k]*marks[k]))
     if wanted>1e-12:requests[k]=wanted;stage_candidates.add(k)
  if WEAK_RULE=="B1A" and released>0 and not red_active:
   for k in sorted((set(hold)&core)-excluded,key=lambda k:(base_ranks[sig,k],ks[k])):
    key=(k,opened[k])
    if key in stage_done or k in stopped or not buyok[i,k] or base_ranks[sig,k]>10:continue
    if not np.isfinite(scs[sig,k]) or scs[sig,k]<entry[k]*1.05 or os[i,k]*adjmult[i,k]<=entry[k]:continue
    wanted=min(released,.5*target,max(0,1.5*target-hold[k]*marks[k]))
    if wanted>1e-12:requests[k]=wanted;stage_candidates.add(k);break
  if WEAK_RULE=="B1B" and released>0 and not red_active:
   candidates=[k for k in order if k not in desired and k not in hold and k not in requests and k not in stopped and k not in excluded and buyok[i,k]]
   if candidates and len(extras)<case_slots:
    k=candidates[0];requests[k]=min(released,target)
  room=max(0,eq*e-mv())''')
  variant=patch(variant,'   if k in hold:\n    adds+=1;', '''   if k in hold:
    if k in stage_candidates:
     stage_done.add((k,opened[k]));stage_adds+=1;stage_add_gross+=g
    adds+=1;''')
  variant=patch(variant,'    buys+=1;opened[k]=i;entry[k]=os[i,k]*adjmult[i,k]', '''    buys+=1;opened[k]=i;entry[k]=os[i,k]*adjmult[i,k]
    if WEAK_RULE in ("A1","A2","A3") and k in core:stage_budget[(k,i)]=target''')
  variant=patch(variant,' rec["extra_buys"]=extra_buys;', ' rec["stage_audit"]=stage_audit;rec["stage_adds"]=stage_adds;rec["stage_trims"]=stage_trims;rec["stage_add_gross"]=stage_add_gross*initial_capital;rec["stage_trim_gross"]=stage_trim_gross*initial_capital;rec["extra_buys"]=extra_buys;')
  # Two-phase replay: run the same morning decision engine using only previous-close marks,
  # with all sales assumed executable and conservatively priced at the prior reference less 3%.
  # Restore actual opening marks and rerun the actual sell engine; buy quantities are frozen
  # to the plan, never increased using actual open, proceeds, or intraday fill information.
  # A failed/insufficient actual sale can block the planned order, never create a replacement.
  import copy
  strict_start=variant.index('\n  for k in set(hold)|')+1
  strict_end=variant.index('\n  for k,v in requests.items():',strict_start)+1
  # The pre-open plan includes all policy decisions and budget calculations, but no purchases.
  plan_source=variant[strict_start:strict_end]
  plan_source=re.sub(r'\b(os|sellok|buyok)\[i,([a-zA-Z_][a-zA-Z_0-9]*)\]',lambda m:{'os':'plan_mark','sellok':'plan_sellok','buyok':'plan_buyok'}[m[1]]+'('+m[2]+')',plan_source)
  assert not re.search(r'\b(os|sellok|buyok)\[i,',plan_source)
  # A dry run must not mutate real journal/portfolio state or diagnostics.
  # Nested function is not used: inline state snapshot restores local variables and collections.
  plan_source=plan_source.replace('  if eq<=0:insolvent=True;break','  if eq<=0:plan_invalid=True').replace('  if eq<=0 or cash<-1e-9:insolvent=True;break','  if eq<=0 or cash<-1e-9:plan_invalid=True')
  plan_source=plan_source.replace('  if eq<=0:insolvent=True;break','  if eq<=0:plan_invalid=True')
  saved_names=['cash','hold','debt','interest','marks','entry','opened','claims','fees','interest_total','buys','sells','trims','adds','blocked','margin_days','margin_sales','journal','broker_fees','taxes','dur','trim_dates','red_active','red_good','recovery_until','extras','extra_buys','extra_turnover']
  # daily_used and phase are initialized before this block.
  saved_names+=['daily_used','phase']
  save_expr=','.join(saved_names)
  start_code='''  fixed_plan=None
  if "_STRICT" in weight_case:
   plan_invalid=False
   def plan_mark(k):
    ref=scs[sig,k]/adjmult[i,k]
    return ref*.97 if np.isfinite(ref) and ref>0 else marks.get(k,float("nan"))
   def plan_sellok(k):return np.isfinite(plan_mark(k)) and plan_mark(k)>0
   def plan_buyok(k):return preopen_limit(i,k,"H2.5") is not None
'''
  start_code+='   saved_plan=('+','.join('copy.copy('+name+')' for name in saved_names)+')\n'
  start_code+='\n'.join(' '+line if line.strip() else line for line in plan_source.splitlines())+'\n'
  start_code+='''   fixed_plan={}
   if not plan_invalid:
    fixed_plan=allocate_lots(requests,lo,{k:preopen_limit(i,k,"H2.5") for k in requests},cash,room,ranks[sig],fee,financing,weight_case,dict(model=case,capital=capital,period=run_period,date=d))
'''
  start_code+='   '+save_expr+'=saved_plan\n'
  variant=variant[:strict_start]+start_code+variant[strict_start:]
  # Reserve intended orders at opening, even if later unfilled; no redistribution from future knowledge.
  variant=patch(variant,'and buyok[i,k] and slots>0:', 'and (buyok[i,k] or price_mode!="OPEN") and slots>0:')
  variant=patch(variant,'and (exit_case=="S1" or k not in tactical_exit) and buyok[i,k]]','and (exit_case=="S1" or k not in tactical_exit) and (buyok[i,k] or price_mode!="OPEN")]')
  # At most original gross budget per name, separate actual fills and lot rounding.
  begin=variant.index('\n  for k,v in requests.items():')+1
  finish=variant.index('\n  for k in set(hold)|',begin)+1
  block=variant[begin:finish]
  lines=block.splitlines()
  assert lines[0]=='  for k,v in requests.items():'
  body="\n".join(lines[1:])
  body=body.replace('   g=min(v*lo,capacity(k)*os[i,k])','   g=min(v*lo*portion0,capacity(k)*fill_px)').replace('   px=os[i,k]','   px=fill_px').replace('os[i,k]*adjmult[i,k]','fill_px*adjmult[i,k]').replace('marks[k]=os[i,k]','marks[k]=fill_px').replace('price=os[i,k]','price=fill_px')
  # Fixed quantity at limit; baseline retains original gross sizing.
  body=body.replace('   if g<1e-12:continue','   if "_RANK" in weight_case or "_BAL" in weight_case or "_ZERO" in weight_case:g=min(qty*fill_px/initial_capital,capacity(k)*fill_px,max(0,eq*e-mv()))\n   if price_mode!="OPEN":g=min(g,qty*fill_px/initial_capital)\n   if g<1e-12:continue')
  body=body.replace('   journal.append(dict(date=d,ticker=ks[k],kind="buy",','   audit["executed"]=int(round(q*initial_capital));audit["price"]=float(fill_px)\n   journal.append(dict(date=d,ticker=ks[k],kind="buy",')
  # No intraday capital redistribution.
  body=body.replace('   if g<1e-12:continue','   if g<1e-12:continue')
  variant=variant[:begin]+'''  planned=[]
  if "_WAIT" in weight_case and i<=entry_pause:requests={}
  if (price_mode!="OPEN" or "_POOL_" in weight_case) and fixed_plan is None:
   pool=allocate_lots(requests,lo,{k:(preopen_limit(i,k,"H2.5") if price_mode!="OPEN" else float(os[i,k]) if buyok[i,k] and np.isfinite(os[i,k]) else None) for k in requests},cash,room,ranks[sig],fee,financing,weight_case,dict(model=case,capital=capital,period=run_period,date=d))
   if "_POOL_" in weight_case:fixed_plan=pool
  for k,v in requests.items():
   if fixed_plan is not None and k not in fixed_plan:continue
   if price_mode!="OPEN" and v*lo<=1e-12:continue
   lim=preopen_limit(i,k,price_mode) if price_mode!="OPEN" else os[i,k]
   # Fix quantity using the maximum payable limit, not the realized intraday price.
   unit=1000 if financing else 1
   if lim is None or not np.isfinite(lim) or lim<=0:continue
   qty=int(np.floor(v*lo*initial_capital/lim/unit+1e-9))*unit
   if fixed_plan is not None:qty=fixed_plan[k][0]
   if (price_mode!="OPEN" or fixed_plan is not None) and qty<=0:continue
   fills=entry_orders(i,k,price_mode)
   # Stricter execution: require additional ticks of penetration and cap by prior ADV.
   if weight_case.endswith("_STRICT2") or weight_case.endswith("_STRICT5"):
    tick=0.01 if lim<10 else .05 if lim<50 else .1 if lim<100 else .5 if lim<500 else 1 if lim<1000 else 5
    depth=2 if weight_case.endswith("_STRICT2") else 5
    if fills and fills[0][1]!=os[i,k] and not ls[i,k]<lim-depth*tick+1e-8:fills=[]
    cap=.05 if depth==2 else .01
    if not np.isfinite(adv20[i,k]) or qty>adv20[i,k]*cap:fills=[]
   audit=dict(model=case,config=weight_case,capital=capital,period=run_period,date=d,ticker=ks[k],limit=float(lim),open=float(os[i,k]),requested=qty,fillable=bool(fills),executed=0,price=None)
   order_audit.append(audit)
   for leg,(portion0,fill_px) in enumerate(fills):
    planned.append((k,v,portion0,fill_px,leg,qty,audit))
  # Open fills first; remaining intraday orders have no known sequence.
  if price_mode!="OPEN":planned.sort(key=lambda z:0 if z[3]==os[i,z[0]] else 1)
  for k,v,portion0,fill_px,leg,qty,audit in planned:
'''+body+"\n"+variant[finish:]
  # Only change 15% hard-stop timing. No new same-day purchase with the proceeds.
  # Preserve exclusion for next morning, so a close-stopped name cannot be immediately repurchased.
  variant=patch(variant,';cash=1.;hold=', ';prior_close_stops=set();cash=1.;hold=')
  assert variant.count('stopped|=early_exit') in (1,2)
  variant=variant.replace('stopped|=early_exit','stopped|=early_exit|prior_close_stops')
  variant=patch(variant,'  nav=equity()', '''  prior_close_stops=set()
  if STOP_MODE!="next_open":
   phase="close_stop15"
   for k in sorted(list(hold),key=lambda k:ks[k]):
    if not (np.isfinite(scs[i,k]) and scs[i,k]<entry[k]*.85):continue
    if opened[k]==i and financing:continue
    # Same-day cash entries are also excluded: daily OHLC cannot establish fill sequence or day-trade eligibility.
    if opened[k]==i:continue
    px=cs[i,k]
    if not np.isfinite(px) or px<=0:continue
    if STOP_MODE=="close_conservative":
     if not (np.isfinite(hs[i,k]) and np.isfinite(ls[i,k]) and hs[i,k]>ls[i,k]):continue
     bound=limits.get((dates[i],ks[k]))
     ref=scs[i-1,k]/adjmult[i,k]
     if bound:
      if px<=bound[1]+1e-7:continue
     elif not np.isfinite(ref) or ref<=0 or px/ref-1<=-.09:continue
    stopped.add(k)
    marks[k]=px
    sell(k)
    if k not in hold:
     prior_close_stops.add(k)
     extras.discard(k)
  nav=equity()''')
  try:compiled=compile(variant,'model_variant','exec')
  except SyntaxError as err:
   print('GENERATED_SOURCE_ERROR',err,flush=True)
   for line_no,line in enumerate(variant.splitlines(),1):
    if abs(line_no-(err.lineno or 0))<=12:print(line_no,repr(line),flush=True)
   raise
  exec(compiled)
  prof=p if model=="M7" else risk_profile(70,50,.25,40,.8,.5)
  cases=[("baseline","never",0.,20,2,"capped",1.,1.,"S1",False,False,"weak","full",1.)]
  if model=="M7":
   cases.extend([
    ("N1","rise",.2,20,2,"capped",1.,1.,"S1",False,False,"weak","full",1.),
    ("N3","gap",.2,30,2,"capped",1.,1.,"S1",False,False,"weak","full",1.),
    ("N4_S2","gap",.2,20,1,"capped",1.5,1.,"S2",False,False,"weak","full",1.),
    ("N4_S8","gap",.2,20,1,"capped",1.5,1.,"S8",False,False,"weak","full",1.),
    ("N5_S6","recovery",0.,20,2,"equal",float("inf"),1.,"S6",False,False,"weak","full",1.),
    ("N6","gap",.2,20,3,"capped",1.25,1.,"tune",True,True,"weak","partial",1.),
    ("N7","gap",.2,20,1,"capped",1.25,1.,"tune",True,True,"weak","full",1.),
    ("N8","gap",.2,20,1,"capped",1.5,1.,"tune",False,True,"weak","partial",1.)])
  else:
   cases.extend([
    ("C2","recovery",0.,20,1,"capped",.5,1.,"S1",False,False,"weak","full",1.),
    ("C3","gap",.2,20,2,"equal",float("inf"),1.,"S1",False,False,"weak","full",1.),
    ("C4_S9","gap",.2,20,5,"equal",float("inf"),1.,"S6_S8",False,False,"weak","full",1.),
    ("C5","gap",.2,20,5,"equal",float("inf"),1.,"tune",False,True,"oldest","partial",1.),
    ("C6","gap",.2,20,5,"equal",float("inf"),1.,"tune",False,True,"oldest","full",.75)])
  cases=[c for c in cases if c[0]==("N7" if model=="M7" else "C6")]
  stress=[("normal",1.,.0625,0.),("fee1.5",1.5,.0625,0.),("fee2",2.,.0625,0.),("adv5",1.,.0625,.05),("adv1",1.,.0625,.01),("combined",2.,.10,.01)]
  stress=[("normal",1.,.0625,0.)]
  for spec in cases:
   for stress_name,cost_mult,rate,participation in stress:
    case,case_trigger,case_threshold,case_window,case_slots,case_size,case_cap,case_fraction,exit_case,use_trim,use_core,sell_order,sell_style,reserve_frac=spec
    case_alloc="none" if case=="baseline" else "new"
    # hybrid_add already implements the same trim and selection as hybrid, plus add-on-rise requests.
    args=(prof,"hybrid",.6,rate,1.2,.4,55,True,True) if model=="M7" else (prof,"hybrid",0.,0.,1.2,.4,40,False,True)
    for weight_case in (["VC_PERSIST_top10days10_2"] if model=="M7" else ["F_BASE@H2.5"]):
     for run_period,year in [("annual",y) for y in YEARS]+[(STAGE,0)]:
      ds=[d for d in dates if START<=d<=END_DATE and (run_period=="continuous" or (run_period=="annual" and d.startswith(str(year))) or (run_period=="early" and d<"2023-01-01") or (run_period=="late" and d>="2023-01-01"))]
      assert ds
      variants["J1"]=(*selection["BASE"],*base_tail)
      m,rows,snap,journal,decisions=simulate(*args,start=ds[0],end=ds[-1])
      assert len(rows)==len(ds) and not m["insolvent"],(year,capital,case,m)
      assert all(abs(t["shares"]/(1000 if model=="M7" else 1)-round(t["shares"]/(1000 if model=="M7" else 1)))<1e-6 for t in journal if t["kind"]=="buy")
      assert min(x["cash"] for x in snap)>=-.01
      assert all(abs(x["equity"]-(x["cash"]+x["stock_value"]+x["receivables"]-x["debt"]-x["accrued"]))<.01 for x in snap)
      if model=="Cash A":assert max(abs(x["debt"])+abs(x["accrued"]) for x in snap)<.01
      m.update(year=year,model=case,capital=capital,start=ds[0],end=ds[-1],days=len(rows),final_equity=snap[-1]["equity"],benchmark=snap[-1]["benchmark"],held_missing=[(x["date"],v["ticker"]) for x in snap for v in x["positions"] if not np.isfinite(cs[dates.get_loc(x["date"]),ki[v["ticker"]]])],held_uncertain_events=[(d,k,reason) for d,k,reason in uncertain if any(x["date"]==d and any(v["ticker"]==k for v in x["positions"]) for x in snap)])
      assert abs(m["ret"]-(m["final_equity"]/capital-1)*100)<1e-6
      monthly=[]
      prevnav=capital;prevbench=100.
      for month in sorted(set(x["date"][:7] for x in snap)):
       z=[x for x in snap if x["date"].startswith(month)]
       bn=100+z[-1]["benchmark"]
       monthly.append(dict(month=month,ret=(z[-1]["equity"]/prevnav-1)*100,benchmark=(bn/prevbench-1)*100))
       prevnav=z[-1]["equity"];prevbench=bn
      # First hard-stop breach per holding episode, independent of actual sale or reason classification.
      # Use adjusted prices to remove ex-dividend and split effects.
      if STOP_MODE=="next_open" and run_period=="continuous":
       seen=set();events15=[]
       for snapshot in snap:
        ii=dates.get_loc(snapshot["date"])
        for position in snapshot["positions"]:
         k=ki[position["ticker"]];key=(position["ticker"],position["entry_date"])
         entry0=position["entry_adjusted"]
         if key in seen or not np.isfinite(scs[ii,k]) or not entry0>0 or scs[ii,k]>=entry0*.85:continue
         seen.add(key)
         row=dict(ticker=position["ticker"],date=snapshot["date"],entry_date=position["entry_date"],loss=(scs[ii,k]/entry0-1)*100)
         prev=scs[ii-1,k]
         row["day_return"]=(scs[ii,k]/prev-1)*100 if np.isfinite(prev) and prev>0 else None
         row["vol_ratio"]=float(V.iloc[ii,k]/adv20[ii,k]) if np.isfinite(V.iloc[ii,k]) and np.isfinite(adv20[ii,k]) and adv20[ii,k]>0 else None
         row["risk"]=signals.get(snapshot["date"],{}).get("score")
         lim=limits.get((dates[ii],ks[k]))
         row["near_down"]=bool(cs[ii,k]<=lim[1]*1.01) if lim and np.isfinite(cs[ii,k]) else (bool(row["day_return"]<=-9) if row["day_return"] is not None else None)
         row["near_down_source"]="official" if lim else "return_proxy"
         row["close_location"]=float((cs[ii,k]-ls[ii,k])/(hs[ii,k]-ls[ii,k])) if np.isfinite(hs[ii,k]) and np.isfinite(ls[ii,k]) and hs[ii,k]>ls[ii,k] else None
         row["market_return"]=float((idx.loc[dates[ii]]/idx.loc[dates[ii-1]]-1)*100)
         if ii+1<len(dates) and dates[ii+1]<=END_DATE:
          row["next_date"]=str(dates[ii+1])
          for name,px in [("open",os[ii+1,k]*adjmult[ii+1,k]),("close",scs[ii+1,k])]:
           row[name]=(px/scs[ii,k]-1)*100 if np.isfinite(px) and px>0 else None
         events15.append(row)
       def stats(key):
        a=np.array([x[key] for x in events15 if x.get(key) is not None],dtype=float)
        return dict(n=len(a),mean=float(a.mean()),median=float(np.median(a)),up=int(sum(a>1e-8)),down=int(sum(a< -1e-8)),flat=int(sum(abs(a)<=1e-8))) if len(a) else dict(n=0)
       m["event15"]=events15
       print("EVENT15_SUMMARY",json.dumps(dict(model=case,events=len(events15),open=stats("open"),close=stats("close"))),flush=True)
      m["monthly"]=monthly
      # Audit only; fixed forward horizons from executable next open.
      if run_period in ("annual","continuous"):
       for ar in m["stage_audit"]:
        ii=dates.get_loc(ar["date"]);k=ki[ar["ticker"]];px=ar["open_adjusted"]
        for h in (1,3,5,10,20):
         jj=ii+h-1
         ar["f"+str(h)]=float((scs[jj,k]/px-1)*100) if jj<len(dates) and dates[jj]<=ds[-1] and np.isfinite(scs[jj,k]) and px>0 else None
        sales=[t for t in journal if t["ticker"]==ar["ticker"] and t["date"]>=ar["date"] and t["kind"]=="sell"]
        if sales:
         t=sales[0];jj=dates.get_loc(t["date"]);endpx=t["price"]*adjmult[jj,k];ar["exit_date"]=t["date"];ar["exit_return_from_trim"]=float((endpx/px-1)*100) if px>0 else None
        else:
         ar["exit_date"]=None;ar["exit_return_from_trim"]=None
        ar["gross_avoided_pnl"]=-ar["trim_shares"]*os[ii,k]*ar["exit_return_from_trim"]/100 if ar["exit_return_from_trim"] is not None and ar["actual_trim"] else None
        print("TRIM_AUDIT",json.dumps(dict(period=run_period,year=year,rule=WEAK_RULE,**ar)),flush=True)
       if run_period=="continuous":
        for yy in range(2019,2027):
         mm=[x["ret"] for x in monthly if x["month"].startswith(str(yy))]
         print("CONT_YEAR",json.dumps(dict(rule=WEAK_RULE,year=yy,ret=float((np.prod([1+v/100 for v in mm])-1)*100))),flush=True)
      # First entry rank is unfiltered signal-day rank; hold cycle includes adds and trims.
      if run_period=="annual":
       snapmap={x["date"]:x for x in snap}
       active={};episodes=[];lastpos={p["ticker"]:p for p in snap[-1]["positions"]}
       for t in journal:
        k=t["ticker"]
        if t["kind"]=="buy":
         si=dates.get_loc(t["date"])-1;ki0=ki[k]
         x=active.setdefault(k,dict(ticker=k,entry=t["date"],rank=int(base_ranks[si,ki0]),role=t.get("role"),gross=0.,net=0.,capital=0.,fees=0.,tax=0.,interest=0.))
         if "market" not in x:
          day=snapmap[t["date"]];x.update(market=market_state(si,day["defensive"],dates.get_loc(t["date"])<=day["recovery_until"]),score=float(signals[dates[si]]["score"]),trend=market_trend(si),signal_date=dates[si],entry_px=t["price"]*adjmult[si+1,ki0])
         x["gross"]+=t["gross"];x["capital"]+=t["gross"]-t["principal"]+t["fee"];x["net"]-=t["gross"]+t["fee"];x["fees"]+=t["fee"]
        elif k in active and t["kind"] in ("sell","trim"):
         x=active[k];x["net"]+=t["gross"]-t["fee"]-t["tax"]-t["interest"];x["fees"]+=t["fee"];x["tax"]+=t["tax"];x["interest"]+=t["interest"]
         if t["kind"]=="sell":
          x.update(exit=t["date"],closed=True,days=dates.get_loc(t["date"])-dates.get_loc(x["entry"]))
          episodes.append(x);del active[k]
       for k,x in active.items():
        if k not in lastpos:raise AssertionError(("unmatched episode",year,k))
        p0=lastpos[k];g=p0["shares"]*p0["mark"]
        x["net"]+=g-p0["accrued"];x["interest"]+=p0["accrued"]
        x.update(exit=snap[-1]["date"],closed=False,days=dates.get_loc(snap[-1]["date"])-dates.get_loc(x["entry"]))
        episodes.append(x)
       for x in episodes:
        x["ret"]=100*x["net"]/x["gross"];x["leveraged_ret"]=100*x["net"]/x["capital"]
        i0=dates.get_loc(x["entry"]);i1=dates.get_loc(x["exit"]);k0=ki[x["ticker"]];px=x["entry_px"]
        z=scs[i0:i1+(0 if x["closed"] else 1),k0]/px-1;z=z[np.isfinite(z)]
        x["peak"]=float(max(0,z.max())*100) if len(z) else None;x["trough"]=float(min(0,z.min())*100) if len(z) else None
        x.update(forward_returns(i0,k0,px))
        x["features"]={name:float(v[i0-1,k0]) if np.isfinite(v[i0-1,k0]) else None for name,v in quality_arrays.items()}
        x["held_closes"]=[float(v/px*100-100) if np.isfinite(v) else None for v in scs[i0:i1+(0 if x["closed"] else 1),k0]][:11]
        if i0>=5:
         prev5=scs[i0-5:i0,k0];prev4=scs[i0-4:i0,k0]
         if np.all(np.isfinite(prev5)) and np.mean(prev5)>0:
          x["bias_prev5"]=float((px/np.mean(prev5)-1)*100)
          x["bias_signal"]=float((prev5[-1]/np.mean(prev5)-1)*100)
         if np.all(np.isfinite(prev4)) and px>0:
          x["bias_live5"]=float((px/((prev4.sum()+px)/5)-1)*100)

       m["rank_episodes"]=episodes
      m["trade_stats"]=trade_stats(snap,journal)
      m["close_stop_count"]=sum(t.get("phase")=="close_stop15" for t in journal if t["kind"]=="sell")
      m["hard_stop_count"]=sum(t.get("reason")=="stop" for t in journal if t["kind"]=="sell")
      m["stop_gap_rows"]=[dict(date=t["date"],ticker=t["ticker"],price=t["price"],shares=t["shares"],phase=t.get("phase")) for t in journal if t["kind"]=="sell" and (t.get("phase")=="close_stop15" or t.get("reason")=="stop")]
      m["early_sells"]=sum(t.get("reason")=="early_exit" for t in journal if t["kind"]=="sell")
      m["trail_sells"]=0
      m["avg_exposure"]=float(np.mean([x["exposure"] for x in snap]))
      m["weight_case"]=weight_case
      results[f"{case}:{capital}:{weight_case}:{run_period}:{year}"]=m
      print("WEIGHT_YEAR",case,weight_case,year,round(m["ret"],5),round(m["dd"],5),flush=True)
def native_json(x):
 if isinstance(x,np.generic):return x.item()
 if isinstance(x,np.ndarray):return x.tolist()
 raise TypeError(type(x).__name__)
assert json.loads(json.dumps({"i":np.int64(2),"f":np.float64(1.5),"b":np.bool_(True),"a":np.array([1,2])},default=native_json))=={"i":2,"f":1.5,"b":True,"a":[1,2]}
assert len(results)==5,len(results)
pathlib.Path("annual_reset.json").write_text(json.dumps(results,ensure_ascii=False,default=native_json))
for model,config in [("N7","VC_PERSIST_top10days10_2")]:
 a=[results[f"{model}:{CAPITAL}:{config}:annual:{y}"] for y in YEARS]
 cont=results[f"{model}:{CAPITAL}:{config}:{STAGE}:0"]
 if STOP_MODE=="next_open" and BIAS_CAP==999 and WEAK_RULE=="BASE" and CAPITAL==6000000 and OPT=="BASE":
  expected=[185.8854,46.0041,53.0725,-10.3248,91.7817,280.8151,377.0946,224.3834] if model=="N7" else [53.7175,15.8871,79.4768,-10.6981,113.4176,94.4005,130.4509,157.6324]
  assert max(abs(x["ret"]-v) for x,v in zip(a,expected[:4] if STAGE=="early" else expected[4:]))<.0002
 print("ROBUST_SUMMARY",json.dumps(dict(opt=OPT,weak_rule=WEAK_RULE,bias_cap=BIAS_CAP,stop_mode=STOP_MODE,model=model,close_stops=cont["close_stop_count"],hard_stops=cont["hard_stop_count"],annual=[x["ret"] for x in a],annual_avg=float(np.mean([x["ret"] for x in a])),positive=int(sum(x["ret"]>0 for x in a)),cagr=((cont["final_equity"]/CAPITAL)**(365.25/(date.fromisoformat(cont["end"])-date.fromisoformat(cont["start"])).days)-1)*100,dd=cont["dd"],missing=len(cont["held_missing"]),uncertain=len(cont["held_uncertain_events"])),default=native_json),flush=True)
assert len(json.loads(pathlib.Path("annual_reset.json").read_text()))==5


# Episode returns on gross purchase notional, net of fees/tax/interest.
# Corporate-action entitlements are not attributed to individual episodes.
def rank_stats(rows):
 n=len(rows)
 if not n:return dict(n=0)
 a=np.array([x["ret"] for x in rows]);g=sum(x["gross"] for x in rows);net=sum(x["net"] for x in rows)
 return dict(n=n,closed=sum(x["closed"] for x in rows),open=n-sum(x["closed"] for x in rows),avg=float(a.mean()),median=float(np.median(a)),weighted=100*net/g,net=net,gross=g,capital=sum(x["capital"] for x in rows),leveraged_avg=float(np.mean([x["leveraged_ret"] for x in rows])),neg=int(sum(a<0)),flat=int(sum(a==0)),pos=int(sum(a>0)),loss5=int(sum(a<=-5)),loss10=int(sum(a<=-10)),loss15=int(sum(a<=-15)),win10=int(sum(a>10)),win20=int(sum(a>20)),win30=int(sum(a>30)),win50=int(sum(a>50)),win100=int(sum(a>100)),min=float(a.min()),max=float(a.max()),days=float(np.mean([x["days"] for x in rows])))
allrows=[];out={}
for year in YEARS:
 m=results[f"N7:{CAPITAL}:VC_PERSIST_top10days10_2:annual:{year}"]
 rows=m["rank_episodes"]
 for x in rows:x["year"]=year
 allrows+=rows
for year in list(range(2019,2027))+[0]:
 rows=[x for x in allrows if not year or x["year"]==year]
 for rank0 in [1,2,3,4,5,6,0]:
  sub=[x for x in rows if rank0==0 or (x["rank"]>=6 if rank0==6 else x["rank"]==rank0)]
  rec=dict(year=year,rank=rank0,all=rank_stats(sub),closed=rank_stats([x for x in sub if x["closed"]]))
  out[f"{year}:{rank0}"]=rec
  print("RANK_STATS",json.dumps(rec,default=native_json),flush=True)
pathlib.Path("rank_annual.json").write_text(json.dumps(out,default=native_json))
pathlib.Path("rank_episodes.json").write_text(json.dumps(allrows,default=native_json))
if OPT=="BASE":
 # Fit cutoffs on 2019-2020 only, then inspect 2021-2022 separately.
 # No later period labels or returns used in this study.
 z=[x for x in allrows if x["closed"]]
 for name in sorted(trend_arrays):
  train=[x for x in z if x["year"]<=2020 and x["features"].get(name) is not None]
  if len(train)<30:continue
  vals=[x["features"][name] for x in train]
  cuts=sorted(set(float(v) for v in np.quantile(vals,[.25,.5,.75])))
  for cut in cuts:
   for yy in [0,2019,2020,2021,2022]:
    rows=[x for x in z if (yy==0 or x["year"]==yy) and x["features"].get(name) is not None]
    for side,sub in [("low",[x for x in rows if x["features"][name]<=cut]),("high",[x for x in rows if x["features"][name]>cut])]:
     print("TREND_AUDIT",json.dumps(dict(feature=name,cut=cut,year=yy,side=side,stats=rank_stats(sub)),default=native_json),flush=True)
 for name,mask in loss_gates.items():
  for yy in [0]+list(YEARS):
   z=[x for x in allrows if x["closed"] and (yy==0 or x["year"]==yy)]
   bad=[x for x in z if mask[dates.get_loc(x["signal_date"]),ki[x["ticker"]]]]
   good=[x for x in z if not mask[dates.get_loc(x["signal_date"]),ki[x["ticker"]]]]
   print("LOSS_GATE_AUDIT",json.dumps(dict(rule=name,year=yy,rejected=rank_stats(bad),kept=rank_stats(good)),default=native_json),flush=True)
 for period in (STAGE,):
  z=[x for x in allrows if x["closed"] and (x["year"]<2023)==(period=="early")]
  for name in sorted(quality_arrays):
   rows=[x for x in z if x["features"].get(name) is not None]
   if len(rows)<10:continue
   med=float(np.median([x["features"][name] for x in rows]))
   for group,sub in [("low",[x for x in rows if x["features"][name]<=med]),("high",[x for x in rows if x["features"][name]>med])]:
    print("FEATURE_AUDIT",json.dumps(dict(period=period,feature=name,group=group,cut=med,stats=rank_stats(sub)),default=native_json),flush=True)



def bias_stats(z,key):
 a=np.array([x[key] for x in z if key in x],dtype=float)
 if not len(a):return dict(n=0)
 return dict(n=len(a),avg=float(a.mean()),median=float(np.median(a)),q10=float(np.quantile(a,.1)),q25=float(np.quantile(a,.25)),q75=float(np.quantile(a,.75)),q90=float(np.quantile(a,.9)),min=float(a.min()),max=float(a.max()),below0=int(sum(a<0)),above5=int(sum(a>5)),above10=int(sum(a>10)),above15=int(sum(a>15)),above20=int(sum(a>20)))
out=[]
for year in [0]+list(range(2019,2027)):
 for rank0 in ([0,1,2,3,4,5,6] if year==0 else [0]):
  z=[x for x in allrows if (not year or x["year"]==year) and (not rank0 or (x["rank"]>=6 if rank0==6 else x["rank"]==rank0))]
  rec=dict(year=year,rank=rank0,**{k:bias_stats(z,k) for k in ("bias_prev5","bias_signal","bias_live5")})
  print("BIAS_STATS",json.dumps(rec,default=native_json),flush=True);out.append(rec)
for g in ("strong","normal","warning","defense","recovery"):
 z=[x for x in allrows if x["market"]==g]
 rec=dict(market=g,**{k:bias_stats(z,k) for k in ("bias_prev5","bias_signal","bias_live5")})
 print("BIAS_STATS",json.dumps(rec,default=native_json),flush=True);out.append(rec)
pathlib.Path("entry_bias.json").write_text(json.dumps(out,default=native_json))

# Descriptive buckets fixed in advance; no fitting to subgroup outcomes.
def quality(z):
 a=np.array([x["ret"] for x in z]);n=len(a)
 if not n:return dict(n=0)
 return dict(n=n,closed=sum(x["closed"] for x in z),avg=float(a.mean()),median=float(np.median(a)),win=int(sum(a>0)),neg=int(sum(a<0)),win20=int(sum(a>20)),win50=int(sum(a>50)),loss10=int(sum(a<=-10)),loss15=int(sum(a<=-15)),weighted=100*sum(x["net"] for x in z)/sum(x["gross"] for x in z),exmax=float((a.sum()-a.max())/(n-1)) if n>1 else None,f5=float(np.mean([x["f5"] for x in z if "f5" in x])) if any("f5" in x for x in z) else None,f20=float(np.mean([x["f20"] for x in z if "f20" in x])) if any("f20" in x for x in z) else None)
if BIAS_CAP==999:
 for period in ("all","2019-2022","2023-2026"):
  z=[x for x in allrows if "bias_live5" in x and (period=="all" or (x["year"]<2023)==(period=="2019-2022"))]
  for lo,hi in [(-100,0),(0,5),(5,10),(10,15),(15,100)]:
   group=[x for x in z if (lo<=x["bias_live5"]<hi if lo== -100 else lo<x["bias_live5"]<=hi or lo==0 and x["bias_live5"]==0)]
   print("BIAS_QUALITY",json.dumps(dict(period=period,lo=lo,hi=hi,all=quality(group),closed=quality([x for x in group if x["closed"]])),default=native_json),flush=True)
for key,m in results.items():
 z=m.get("rank_episodes",[])
 print("CAP_RESULT",json.dumps(dict(cap=BIAS_CAP,key=key,ret=m["ret"],dd=m["dd"],buys=m["buys"],sells=m["sells"],exposure=m["exposure"],fees=m["fees"],interest=m["interest"],quality=quality(z),monthly=m["monthly"]),default=native_json),flush=True)

for key,m in results.items():
 print("WEAK_RESULT",json.dumps(dict(rule=WEAK_RULE,key=key,ret=m["ret"],dd=m["dd"],early_sells=m["early_sells"],hard_stops=m["hard_stop_count"],quality=quality(m.get("rank_episodes",[])),exposure=m["exposure"],stage_adds=m.get("stage_adds"),stage_trims=m.get("stage_trims"),stage_add_gross=m.get("stage_add_gross"),stage_trim_gross=m.get("stage_trim_gross"),monthly=m["monthly"]),default=native_json),flush=True)
