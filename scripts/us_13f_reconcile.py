"""Conservative reconciliation of public 13F holdings, not actual trades."""
from collections import defaultdict, Counter
def flag(v):
 return str(v or "").strip().upper() in ("Y","YES","TRUE","1")
def amendment(v):
 v=" ".join(str(v or "").upper().split())
 if v=="RESTATEMENT":return "replace"
 if v in ("NEW HOLDINGS","NEW HOLDINGS ENTRIES"):return "add"
 return None
def reconcile(entries):
 """Entries sorted by amendment number; never infer missing amendment types."""
 base=[e for e in entries if not e["form"].endswith("/A")]
 mods=[e for e in entries if e["form"].endswith("/A")]
 if any(amendment(e.get("amendment_type")) is None or not str(e.get("amendment_number") or "").isdigit() for e in mods):return None,"unknown_amendment"
 mods.sort(key=lambda e:int(e["amendment_number"]))
 # A complete, explicitly designated restatement supersedes earlier reports.
 # Do not require an earlier filing that the restatement replaces.
 restart=[i for i,e in enumerate(mods) if amendment(e["amendment_type"])=="replace" and e.get("absence_safe") and e.get("verified_lines") is not None]
 if restart:
  i=restart[-1];anchor=mods[i];mods=mods[i+1:];first=int(anchor["amendment_number"])+1
 else:
  if len(base)!=1:
   # Identical, independently retrieved full tables are duplicates only when
   # cover scope and complete line content also agree.
   if not base or any(e.get("verified_lines") is None for e in base):return None,"ambiguous_original"
   signature=lambda e:(e.get("report_type"),e.get("confidential"),e.get("absence_safe"),sorted(tuple(x) for x in e["verified_lines"]))
   if any(signature(e)!=signature(base[0]) for e in base[1:]):return None,"ambiguous_original"
  anchor=max(base,key=lambda e:(e.get("filed",""),e.get("accession","")));first=1
 if [int(e["amendment_number"]) for e in mods]!=list(range(first,first+len(mods))):return None,"amendment_sequence"
 state=dict(anchor["positions"]);complete=anchor.get("absence_safe",False);last=anchor
 lines=anchor.get("verified_lines")
 for e in mods:
  typ=amendment(e["amendment_type"])
  if typ=="replace":state=dict(e["positions"]);complete=e.get("absence_safe",False);lines=e.get("verified_lines")
  else:
   overlap=state.keys() & e["positions"].keys()
   incoming=e.get("verified_lines")
   if overlap:
    if lines is None or incoming is None:return None,"overlapping_supplement"
    # Full line identity includes discretion, other manager, voting, class,
    # quantity and value. Identical lines remain ambiguous, not added twice.
    existing=Counter(tuple(x) for x in lines);added=Counter(tuple(x) for x in incoming)
    # Exact repeated lines outside the tracked ordinary-share universe do not
    # invalidate otherwise disjoint tracked positions. Still isolate any
    # repeated tracked line, which could represent an ambiguous duplicate.
    duplicates=existing.keys() & added.keys()
    if any(x[0] in overlap and len(x)>=12 and not x[3] and x[4]=="SH" for x in duplicates):return None,"overlapping_supplement"
    if any(len(x)<12 for x in duplicates):return None,"overlapping_supplement"
    for c,v in e["positions"].items():
     if c in state:
      old=state[c];state[c]=[old[0]+v[0],old[1]+v[1] if old[1] is not None and v[1] is not None else None]
     else:state[c]=v
   else:state.update(e["positions"])
   lines=lines+incoming if lines is not None and incoming is not None else None
   complete=complete and e.get("absence_safe",False)
  last=e
 return dict(positions=state,absence_safe=complete,last=last),"ok"

def reviewed_partial(entries, tracked, evidence):
 """Conservative security-level recovery. Never infer zero from a partial state."""
 ordered=sorted(entries,key=lambda e:(e.get("filed",""),e["accession"]))
 def lines(e):
  if e.get("verified_lines") is not None:return e["verified_lines"]
  x=evidence.get(e["accession"],{})
  if x.get("tracked_totals_match") and x.get("metadata_match"):return x.get("lines")
  return None
 def full(e):
  return e.get("verified_lines") is not None or bool(evidence.get(e["accession"],{}).get("count_matches") and evidence.get(e["accession"],{}).get("tracked_totals_match") and evidence.get(e["accession"],{}).get("metadata_match"))
 def counts(e):return Counter(tuple(x) for x in lines(e) or [])
 def per(c,ls):return Counter({x:n for x,n in ls.items() if len(x)>=12 and x[0]==c and not x[3] and x[4]=="SH"})
 def aggregate(ls):
  return [sum(int(x[5])*n for x,n in ls.items()),sum(int(x[6])*n for x,n in ls.items())]
 if not ordered or any(lines(e) is None for e in ordered):return None,"unverified_source"
 originals=[e for e in ordered if not e["form"].endswith("/A")]
 mods=[e for e in ordered if e["form"].endswith("/A")]
 if any(amendment(e.get("amendment_type")) is None for e in mods):return None,"unknown_amendment"
 # Latest explicit restatement can anchor positive holdings even with an
 # incomplete earlier chain. Never assert absence for these recovered groups.
 restatements=[e for e in mods if amendment(e["amendment_type"])=="replace"]
 if restatements:
  anchor=restatements[-1]
  if not full(anchor) and not evidence.get(anchor["accession"],{}).get("tracked_totals_match"):return None,"unverified_restatement"
  later=[e for e in ordered if (e.get("filed",""),e["accession"])>(anchor.get("filed",""),anchor["accession"])]
  # A later original or repeated amendment number is not silently discarded.
  if any(not e["form"].endswith("/A") for e in later):return None,"ambiguous_original"
  try:
   if [int(e["amendment_number"]) for e in later]!=list(range(int(anchor["amendment_number"])+1,int(anchor["amendment_number"])+1+len(later))):return None,"amendment_sequence"
  except (TypeError,ValueError):return None,"amendment_sequence"
  active=[anchor]+later
 elif len(originals)==1:
  try:
   if [int(e["amendment_number"]) for e in mods]!=list(range(1,len(mods)+1)):return None,"amendment_sequence"
  except (TypeError,ValueError):return None,"amendment_sequence"
  active=originals+mods
 elif len(originals)>1 and not mods:
  # Multiple original reports: only retain positions identical in every
  # complete source, not disjoint entries or merely matching aggregate totals.
  cc=[counts(e) for e in originals]
  out={}
  universe=set().union(*(e["positions"].keys() for e in originals))
  for c in universe:
   parts=[per(c,x) for x in cc]
   if parts[0] and all(x==parts[0] for x in parts[1:]):out[c]=aggregate(parts[0])
  return dict(positions=out,absence_safe=False,last=ordered[-1],excluded_cusips=sorted(universe-set(out)),repair_mode="original_consensus"),"partial_original_consensus"
 else:return None,"ambiguous_original"
 acc=counts(active[0]);universe=set().union(*(e["positions"].keys() for e in active))
 blocked=set()
 for e in active[1:]:
  nxt=counts(e)
  if amendment(e.get("amendment_type"))!="add":return None,"unexpected_amendment"
  # A full table repeats every earlier line including multiplicity; the
  # later table is a verified superset, not an additive second copy.
  if not (acc-nxt):
   acc=nxt
   continue
  # Partial overlap: retain only unambiguous security-level evidence.
  # Identical complete per-security line multisets are counted once.
  # Different overlapping multisets cannot establish whether quantities
  # were corrected or supplemented, so quarantine that security.
  for c in universe:
   a,b=per(c,acc),per(c,nxt)
   if not b:continue
   if not a:acc.update(b)
   elif a==b:continue
   else:blocked.add(c)
  # Retain non-tracked lines only for the next full-table comparison.
  # Disable full-table shortcut after partial overlap by preserving the
  # union of the non-tracked line multisets, never erasing earlier rows.
  for x,n in nxt.items():
   if x[0] not in tracked:acc[x]=max(acc[x],n)
 out={c:aggregate(per(c,acc)) for c in universe if c not in blocked and per(c,acc)}
 return dict(positions=out,absence_safe=False,last=active[-1],excluded_cusips=sorted(blocked),repair_mode="verified_security_recovery"),"partial_security_recovery" if blocked else "verified_recovery"


def compare(old,new,cusip):
 if cusip in old.get('excluded_cusips',[]) or cusip in new.get('excluded_cusips',[]):return None
 a=old["positions"].get(cusip);b=new["positions"].get(cusip)
 if a is None and b is None:return None
 if a is None:
  if not old["absence_safe"]:return None
  return (0,b,"newly_reported")
 if b is None:
  if not new["absence_safe"]:return None
  return (a,0,"no_longer_reported")
 return (a,b,"paired")
