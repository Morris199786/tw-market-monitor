"""Turn the 2018-05..10 backfill into a package shaped like the uploaded ones (p2018), so prep.py can read it.
Usage: python build_p2018.py <raw_dir> <out_package_dir>"""
import glob, gzip, json, os, re, sys

raw, out = sys.argv[1], sys.argv[2]
os.makedirs(f"{out}/research_market_cache", exist_ok=True); os.makedirs(f"{out}/evidence", exist_ok=True)
load = lambda f: json.loads(gzip.open(f).read())
clean = lambda s: re.sub(r"<[^>]*>|\s+", "", str(s))
def num(x):
    try: return float(clean(x).replace(",", ""))
    except ValueError: return None
def iso(s):
    a = re.findall(r"\d+", str(s))
    if len(a) == 1 and len(a[0]) in (7, 8): a = [a[0][:-4], a[0][-4:-2], a[0][-2:]]
    y, m, d = map(int, a); y = y + 1911 if y < 1911 else y
    return f"{y:04d}-{m:02d}-{d:02d}"

index = {}; n_tw = n_tp = 0
for f in sorted(glob.glob(f"{raw}/twse_quote/*.json.gz")):
    d = os.path.basename(f)[:10]; x = load(f)
    if x.get("stat") != "OK": continue
    stocks = {}
    for t in x.get("tables", []):
        F = t.get("fields") or []
        if "每日收盤行情" in t.get("title", "") and "開盤價" in F:
            ix = {k: F.index(k) for k in ("證券代號", "開盤價", "最高價", "最低價", "收盤價", "成交股數")}
            for r in t["data"]:
                stocks[clean(r[ix["證券代號"]])] = dict(open=r[ix["開盤價"]], high=r[ix["最高價"]], low=r[ix["最低價"]], close=r[ix["收盤價"]], volume=r[ix["成交股數"]])
        if "價格指數(臺灣證券交易所)" in t.get("title", ""):
            for r in t["data"]:
                if clean(r[0]) == "發行量加權股價指數": index[d] = num(r[1])
    if len(stocks) > 700:
        json.dump(dict(date=d, market="twse", stocks=stocks), open(f"{out}/research_market_cache/{d}_twse.json", "w")); n_tw += 1
for f in sorted(glob.glob(f"{raw}/tpex_quote/*.json.gz")):
    d = os.path.basename(f)[:10]; x = load(f)
    t = (x.get("tables") or [{}])[0]; F = t.get("fields") or []
    if "開盤" not in F: continue
    ix = {k: F.index(k) for k in ("代號", "開盤", "最高", "最低", "收盤", "成交股數")}
    stocks = {clean(r[ix["代號"]]): dict(open=r[ix["開盤"]], high=r[ix["最高"]], low=r[ix["最低"]], close=r[ix["收盤"]], volume=r[ix["成交股數"]]) for r in t["data"]}
    if len(stocks) > 500:
        json.dump(dict(date=d, market="tpex", stocks=stocks), open(f"{out}/research_market_cache/{d}_tpex.json", "w")); n_tp += 1

def pick(F, row, pats):
    for p in pats:
        for i, f in enumerate(F):
            if re.search(p, clean(f)): return row[i]
    return None
ev = []
for f in sorted(glob.glob(f"{raw}/events/*.json.gz")):
    src = re.sub(r"_20[0-9][0-9]-.*", "", os.path.basename(f))
    try: x = load(f)
    except Exception: continue
    for t in x.get("tables", [x]):
        F = t.get("fields") or []
        if not any("代號" in str(k) for k in F): continue
        for row in t.get("data") or []:
            d = iso(pick(F, row, [r"除權.*日期", r"恢復買賣日期", r"恢復交易日期", r"資料日期", r"日期"]))
            k = clean(pick(F, row, [r"股票代號", r"證券代號", r"代號"]))
            prev = num(pick(F, row, [r"除權息前.*價", r"停止買賣前.*價", r"最後交易日.*價"]))
            ref = num(pick(F, row, [r"除權息參考價", r"恢復買賣.*參考價", r"恢復交易.*參考價"]))
            rawd = {clean(a): (b if isinstance(b, str) else str(b)) for a, b in zip(F, row)}
            up = num(pick(F, row, [r"漲停價"])); dn = num(pick(F, row, [r"跌停價"]))
            rawd["漲停價格"] = str(up) if up else None; rawd["跌停價格"] = str(dn) if dn else None
            ev.append(dict(event=dict(source=src, date=d, ticker=k, prev=prev, ref=ref, factor=ref / prev if prev and ref else None, raw=rawd),
                           mops_candidates=[], secondary_candidates=[]))
json.dump(ev, open(f"{out}/evidence/event_evidence.json", "w"), ensure_ascii=False)
json.dump(index, open(f"{out}/m7_historical_index.json", "w")); json.dump({}, open(f"{out}/fz14_research_signals.json", "w"))
json.dump([], open(f"{out}/manual.json", "w"))
print("twse days", n_tw, "tpex days", n_tp, "index days", len(index), "events", len(ev),
      {s: sum(e["event"]["source"] == s for e in ev) for s in sorted({e["event"]["source"] for e in ev})})
