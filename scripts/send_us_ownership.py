import argparse, collections, datetime as dt, gzip, hashlib, json, os, pathlib, subprocess, urllib.request, urllib.error
from zoneinfo import ZoneInfo
ROOT=pathlib.Path("data/us_insider")
def read(p,ref=None):
    b=subprocess.check_output(["git","show",f"{ref}:{p}"]) if ref else pathlib.Path(p).read_bytes()
    return json.loads(gzip.decompress(b) if str(p).endswith(".gz") else b)
def digest(x):return hashlib.sha256(json.dumps(x,sort_keys=True,ensure_ascii=False).encode()).hexdigest()
def snapshot(kind,ref=None):
    if kind=="insider":
        d=read(ROOT/"latest.json.gz",ref)
        return {digest([r["ticker"],r["owner_id"],r.get("original_accession") or r["accession"],r["row"]]):(digest([r.get(k) for k in ("date","side","raw_shares","raw_price","post_shares","security","ownership","purchase_class")]),r) for r in d["transactions"]+d["sales"]}
    d=read(ROOT/"institutional.json",ref);out={}
    prices={(r["ticker"],p):r.get("quarter_price") for p,rs in d["summary"].items() for r in rs}
    for t,m in d["shards"].items():
        for r in read(ROOT/m["file"],ref)["rows"]:
            k=digest([t,r["cik"],r["period"]])
            out[k]=(digest([r.get(k) for k in ("shares","previous_shares","change","position_status")]),dict(r,quarter_price=prices.get((t,r["period"]))))
    return out
def money(n):return "$"+(f"{n/1e6:,.2f}M" if n>=1e6 else f"{n/1e3:,.1f}K" if n>=1000 else f"{n:,.2f}")
def date():return dt.datetime.now(ZoneInfo("Asia/Taipei")).strftime("%m/%d")
LABEL={"confirmed_market":"公開市場交易","discretionary_candidate":"一般交易","scheduled_plan":"10b5-1 預定交易","private_purchase":"協議交易","plan_uncertain":"計畫歸屬未確認"}
def insider_message(rr):
    groups=collections.defaultdict(list)
    for r in rr:groups[(r["ticker"],r["owner_id"],r["date"],r["side"],r.get("security"),r.get("ownership"),r.get("purchase_class"))].append(r)
    by=collections.defaultdict(list)
    for k,rs in groups.items():
        n=sum(r["raw_shares"] for r in rs);a=sum(r["amount"] for r in rs)
        if n<=0:continue
        r=rs[-1];delta=None
        if len(rs)==1 and not r.get("joint") and r.get("post_shares") is not None:
            post=r["post_shares"];old=post-n if r["side"]=="buy" else post+n
            if old>0:delta=(post-old)/old*100
        by[k[3]].append((a,n,r,delta,max(x["filed"] for x in rs)))
    from html import escape
    buy=sum(x[0] for x in by["buy"]);sell=sum(x[0] for x in by["sell"])
    lines=[f"<b>🇺🇸 美股內部人交易｜{date()}</b>",f"新增交易：買進 {len(by['buy'])} 筆・賣出 {len(by['sell'])} 筆",f"買進 {money(buy)}｜賣出 {money(sell)}"]
    sections=[]
    for side,label in [("buy","🟢 買進"),("sell","🔴 賣出")]:
        v=sorted(by[side],key=lambda x:x[0],reverse=True)
        if not v:continue
        blocks=[]
        for a,n,r,p,fd in v[:10]:
            change="未確認" if p is None else f"{p:+.1f}%"
            role=r.get('role') or '身分未揭露'
            for old,new in (("高階主管 COO","營運長 COO"),("高階主管 CEO","執行長 CEO"),("高階主管 CFO","財務長 CFO"),("高階主管 President, HES Division","HES 事業部總裁")):
                if role==old:role=new;break
            owner=r['owner']
            if owner.isupper():owner=owner.title()
            blocks.append("\n".join([f"<b>{escape(r['ticker'])}　{money(a)}</b>",f"{escape(owner)}（{escape(role)}）",f"{n:,.0f} 股 × {money(a/n)}",f"{LABEL.get(r.get('purchase_class'),'未分類')}｜持股 {change}",f"交易 {r['date'][5:].replace('-','/')}・申報 {fd[5:].replace('-','/')}"]))
        sections.append((label,len(v),blocks))
    # One Telegram message; trim only whole display blocks if the limit is reached.
    def render():
        out=list(lines)
        for label,count,blocks in sections:
            out+=["","━━━━━━━━━━━━━",f"<b>{label}｜{count} 筆</b>"]
            for block in blocks:out+=["",block]
            if count>len(blocks):out+=["",f"另有 {count-len(blocks)} 筆，請至網站查看"]
        return "\n".join(out)
    msg=render()
    while len(msg.encode("utf-16-le"))//2>3800:
        candidates=[x for x in sections if x[2]]
        if not candidates:raise RuntimeError("Insider message exceeds Telegram limit")
        max(candidates,key=lambda x:len(x[2]))[2].pop()
        msg=render()
    return msg
def institutional_message(rr):
    lines=[f"🏦 美股13F機構持股｜{date()}","本次新增申報"]
    for p in sorted({r["period"] for r in rr},reverse=True):
        q=(int(p[5:7])+2)//3;lines+=["",f"{p[:4]} Q{q}"]
        totals=[]
        for direction,label in [(1,"🟢 增持"),(-1,"🔴 減持")]:
            groups=collections.defaultdict(list)
            for r in rr:
                if r["period"]==p and r["change"]*direction>0:groups[r["ticker"]].append(r)
            v=[]
            for t,rs in groups.items():
                n=sum(abs(r["change"]) for r in rs);px=rs[0].get("quarter_price");a=n*px if px else None
                old=sum(r["previous_shares"] for r in rs)
                v.append((t,n,a,rs,direction*n/old*100 if old else None))
            totals.append(sum(x[2] or 0 for x in v) if all(x[2] is not None for x in v) else None)
            if not v:continue
            v.sort(key=lambda x:(x[2] is not None,x[2] or 0),reverse=True);lines.append(f"{label} Top {min(10,len(v))}")
            for i,(t,n,a,rs,pct) in enumerate(v[:10],1):
                lines.append(f"{i}. {t}｜{money(a) if a is not None else '金額未確認'}｜{n:,.0f}股｜{len(rs)}家｜{'比例未確認' if pct is None else f'{pct:+.1f}%'}")
        lines.append(f"涉及機構 {len({r['cik'] for r in rr if r['period']==p})} 家")
        if all(x is not None for x in totals):
            a,b=totals;lines.append(f"增持 {money(a)}｜減持 {money(b)}｜淨額 {'+' if a>=b else '−'}{money(abs(a-b))}")
    lines+=["","金額按季末股價估算，非實際成交；新增／不再申報不等同買入／清倉。"]
    return "\n".join(lines)
def send(msg, html=False):
    token=os.environ["TELEGRAM_BOT_TOKEN"];chat=os.environ["TELEGRAM_CHAT_ID"]
    if not token or not chat:raise RuntimeError("Telegram credentials unavailable")
    chunks=[];cur=""
    for line in msg.splitlines():
        if len((cur+"\n"+line).encode("utf-16-le"))//2>3800:chunks.append(cur);cur=""
        cur=(cur+"\n"+line).lstrip("\n")
    if cur:chunks.append(cur)
    for chunk in chunks:
        req=urllib.request.Request(f"https://api.telegram.org/bot{token}/sendMessage",data=json.dumps({"chat_id":chat,"text":chunk,**({"parse_mode":"HTML"} if html else {})}).encode(),headers={"Content-Type":"application/json"})
        try:
            with urllib.request.urlopen(req,timeout=30) as response:
                if not json.load(response).get("ok"):raise RuntimeError("Telegram rejected message")
        except urllib.error.HTTPError as e:raise RuntimeError(f"Telegram HTTP {e.code}") from None
def filing_ids(kind,ref=None):
    if kind=="insider":
        d=read(ROOT/"filing_cache.json.gz",ref)
        return {k.rsplit(":",1)[-1] for k in d["entries"]}
    if ref:
        paths=subprocess.check_output(["git","ls-tree","-r","--name-only",ref,str(ROOT/"institutional_raw")],text=True).splitlines()
    else:
        paths=list((ROOT/"institutional_raw").glob("20*.json.gz"))
    return {r["accession"] for p in paths if pathlib.Path(p).name[:2]=="20" and str(p).endswith(".json.gz") for r in read(p,ref)}
def select_new(kind,now,old_ids,new_ids,seen,earliest,eligible_13f=None,latest_period=None):
    result=[]
    for k,(sig,r) in now.items():
        acc=r["accession"]
        if acc not in new_ids or acc in old_ids or acc in seen or r["filed"]<earliest:continue
        if kind=="insider":
            if r.get("amendment") or r.get("original_accession"):continue
            # Match the site's general trades per row. research_eligible is buy-only.
            if r.get("side") not in ("buy","sell") or r.get("purchase_class") not in ("confirmed_market","discretionary_candidate"):continue
        else:
            # Only fresh original filings for the newest reporting quarter.
            # Never notify historical-quarter amendments, delayed repairs or backfills.
            if eligible_13f is None or acc not in eligible_13f or r["period"]!=latest_period or not r["change"]:continue
        result.append(r)
    return result
def main():
    ap=argparse.ArgumentParser();ap.add_argument("kind",choices=["insider","institutional"]);ap.add_argument("--before",required=True);ap.add_argument("--after",required=True);ap.add_argument("--dry-run",action="store_true");args=ap.parse_args()
    p=ROOT/f"telegram_{args.kind}_accessions.json"
    seen=set(read(p)) if p.exists() else set()
    old_ids=filing_ids(args.kind,args.before);new_ids=filing_ids(args.kind,args.after)
    # Routine overlapping SEC scan, not historical backfills. Filing date, not transaction date.
    before_data=read(ROOT/("latest.json.gz" if args.kind=="insider" else "institutional.json"),args.before)
    cutoff=(dt.datetime.now(dt.timezone.utc).date()-dt.timedelta(days=3)).isoformat()
    eligible=None;latest_period=None
    if args.kind=="institutional":
        after_data=read(ROOT/"institutional.json",args.after)
        latest_period=after_data["latest_period"]
        eligible=set()
        # Raw accession metadata is authoritative; comparison rows may be rebuilt
        # by an old-quarter amendment and must never masquerade as new reports.
        if after_data.get("incremental_audit",{}).get("status") in ("success","partial"):
            old_pending={x["accession"] for x in before_data.get("pending_filings",[])}
            for path in subprocess.check_output(["git","ls-tree","-r","--name-only",args.after,str(ROOT/"institutional_raw")],text=True).splitlines():
                if pathlib.Path(path).name!=latest_period+".json.gz":continue
                for row in read(path,args.after):
                    if row["accession"] in old_ids or row["accession"] in old_pending:continue
                    if row.get("form")!="13F-HR" or row.get("period")!=latest_period:continue
                    if row.get("filed","")<cutoff or row.get("filed","")>dt.datetime.now(dt.timezone.utc).date().isoformat():continue
                    eligible.add(row["accession"])
    delta=select_new(args.kind,snapshot(args.kind,args.after),old_ids,new_ids,seen,cutoff,eligible,latest_period)
    if delta:
        msg=insider_message(delta) if args.kind=="insider" else institutional_message(delta)
        if args.dry_run:print(msg)
        else:send(msg, html=args.kind=='insider')
    else:print("No newly fetched eligible filings; no Telegram message")
    if not args.dry_run and delta:
        seen.update(r["accession"] for r in delta)
        tmp=p.with_suffix(".tmp");tmp.write_text(json.dumps(sorted(seen)));tmp.replace(p)
if __name__=="__main__":main()
