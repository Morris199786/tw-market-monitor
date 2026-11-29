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

def compare(old,new,cusip):
 a=old["positions"].get(cusip);b=new["positions"].get(cusip)
 if a is None and b is None:return None
 if a is None:
  if not old["absence_safe"]:return None
  return (0,b,"newly_reported")
 if b is None:
  if not new["absence_safe"]:return None
  return (a,0,"no_longer_reported")
 return (a,b,"paired")
