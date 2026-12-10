import json,pathlib,re,os
p=pathlib.Path('research/annual_marketcap_fixed.py')
s=p.read_text()
heat=json.loads(pathlib.Path('frozen/heatmap_snapshot.json').read_text())['tickers']
pools=json.loads(pathlib.Path('frozen/annual_marketcap_pools.json').read_text())
mode=os.environ['POOL_SIZE']; fix=os.environ['HOLD_RANK'] in ('full','full_all')
all_weak=os.environ['HOLD_RANK']=='full_all'
assert len(heat)==317
assert [len(pools[str(y)]['tickers']) for y in range(2019,2027)]==[404,413,412,413,403,414,406,398]
for y,x in pools.items():
 if mode=='A':x['tickers']=heat
pathlib.Path('annual_marketcap_pools.json').write_text(json.dumps(pools))
s,n=re.subn(r'^heat_ids=set\(.*\)$','heat_ids=set('+repr(heat)+')',s,flags=re.M)
assert n==1
s=s.replace('assert all(len(v["tickers"])==300 for v in annual_pools.values())','assert all(len(v["tickers"])>=317 for v in annual_pools.values())')
s=s.replace('for model in ("M7","Cash A"):','for model in ("Cash A",):' if mode=='A' else 'for model in ("M7",):')
s=s.replace('for capital in (2000000,6000000,20000000):','for capital in (6000000,):' if mode=='A' else 'for capital in (2000000,6000000,20000000):')
old=' yr=str(dates[min(i+1,len(dates)-1)])[:4]'
assert s.count(old)==1
s=s.replace(old,old+'\n if yr<"2019":yr="2019"')
if mode=='A':
 pathlib.Path('research/m7_universe.json').write_text(json.dumps(heat))
 start=s.index('# Daily exchange cache')
 stop=s.index("marker='metrics,rows",start)
 s=s[:start]+s[stop:]
 s=s.replace('pool=POOL,pool_mode=POOL_MODE,','')
# Full score uses the same 85/15 momentum and volume recipe, but on data-valid members, not the entry gate.
# Entry rankings, entry filters, stop, hold eligibility, position sizing, market gates remain unchanged.
marker='N=sum(START<=d<=END_DATE for d in dates)'
assert s.count(marker)==1
s=s.replace(marker,'''hold_mask=ok if "pool" not in globals() else ok & pool
hold_score=(.85*rank(old.where(hold_mask))+.15*rank(vol.where(hold_mask))).to_numpy()
assert np.isfinite(hold_score).sum()>0
def hold_key(sig,k):
 v=hold_score[sig,k]
 return (-float(v) if np.isfinite(v) else float("inf"),ks[k])
hold_rank_audit={"mode":'''+repr(mode)+''' ,"fix":'''+repr(fix)+''',"all_weak":'''+repr(all_weak)+''',"full_score_count":int(np.isfinite(hold_score).sum()),"entry_score_count":int(uu.to_numpy().sum()),"missing_comparisons":0,"changed_overflow":0}
def retained_key(sig,k,ranks):
 return hold_key(sig,k)
'''+marker)
# Patch generated variant before it is compiled; only the core retention key and margin tactical weak release key.
if fix:
 marker="  # Two-phase replay:"
 assert s.count(marker)==1
 s=s.replace(marker,'''  lines=variant.splitlines()
  matches=[i for i,line in enumerate(lines) if line.startswith("  retained=sorted(")]
  assert len(matches)==1,matches
  j=matches[0]
  assert "key=lambda k:(ranks[sig,k],ks[k])" in lines[j]
  lines[j]=lines[j].replace("key=lambda k:(ranks[sig,k],ks[k])","key=lambda k:hold_key(sig,k)")
  variant="\\n".join(lines)+"\\n"
  if model=="Cash A" and '''+repr(all_weak)+''':
   old='if sell_order=="oldest":return sorted(extras & set(hold),key=lambda k:(opened[k],ks[k]))'
   assert variant.count(old)==1
   variant=variant.replace(old,'if sell_order=="oldest":return sorted(extras & set(hold),key=lambda k:hold_key(sig,k),reverse=True)')
  if model=="M7":
   old="return sorted(extras & set(hold),key=lambda k:(ranks[sig,k],ks[k]),reverse=True)"
   assert variant.count(old)==1
   variant=variant.replace(old,"return sorted(extras & set(hold),key=lambda k:hold_key(sig,k),reverse=True)")
'''+marker)
# Keep full annual and continuous comparisons; preserve split-window validation.
s=s[:s.index('assert len(results)==44,len(results)')]+'''assert len(results)=='''+str(11 if mode=='A' else 33)+''',len(results)
pathlib.Path("annual_reset.json").write_text(json.dumps(results,ensure_ascii=False))
pathlib.Path("hold_rank_audit.json").write_text(json.dumps(hold_rank_audit))
for key,m in results.items():
 print("HOLD_RANK_RESULT",key,m["ret"],m["dd"],m["trade_stats"],flush=True)
'''
# Remove placeholder counters not measured.
s=s.replace(',"missing_comparisons":0,"changed_overflow":0','')
compile(s,str(p),'exec')
p.write_text(s)
