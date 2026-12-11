"""Turn the raw backfill (fetch_raw.py) into panels aligned with the price panel.
Chip panels: institutional net buys (shares) by foreign / trust / dealer, margin and short balances (lots).
Revenue: monthly revenue, usable from the first trading day after the 10th of the next month (legal deadline).
Usage: python parse_raw.py <dev.npz> <raw_dir> <out.npz>"""
import glob, gzip, json, os, re, sys
import numpy as np

z = np.load(sys.argv[1]); dates = [str(x) for x in z["dates"]]; ticks = [str(x) for x in z["ticks"]]
raw = sys.argv[2]; T, K = len(dates), len(ticks)
di = {d: i for i, d in enumerate(dates)}; tj = {t: j for j, t in enumerate(ticks)}
num = lambda s: float(str(s).replace(",", "").strip() or "nan") if str(s).strip() not in ("", "--", "-") else np.nan
P = {k: np.full((T, K), np.nan) for k in ("foreign", "trust", "dealer", "inst_total", "margin_bal", "short_bal")}
have = {k: np.zeros(T, bool) for k in ("twse_inst", "tpex_inst", "twse_margin", "tpex_margin")}

def load(path):
    try: return json.loads(gzip.open(path).read())
    except Exception: return None

def put(i, t, **kv):
    j = tj.get(t.strip())
    if j is None: return
    for k, v in kv.items():
        P[k][i, j] = v if np.isnan(P[k][i, j]) else P[k][i, j] + v

for f in sorted(glob.glob(f"{raw}/twse_inst/*.json.gz")):
    d = os.path.basename(f)[:10]; i = di.get(d); x = load(f)
    if i is None or not x or x.get("stat") != "OK": continue
    F = x["fields"]
    fx = [k for k, n in enumerate(F) if "外" in n and "買賣超" in n]
    tr = [k for k, n in enumerate(F) if n.startswith("投信買賣超")]
    de = [k for k, n in enumerate(F) if n == "自營商買賣超股數"] or [k for k, n in enumerate(F) if n.startswith("自營商買賣超") and "(" in n]
    tot = [k for k, n in enumerate(F) if n.startswith("三大法人買賣超")]
    for row in x["data"]:
        put(i, row[0], foreign=sum(num(row[k]) for k in fx), trust=sum(num(row[k]) for k in tr),
            dealer=sum(num(row[k]) for k in de), inst_total=num(row[tot[0]]))
    have["twse_inst"][i] = True

for f in sorted(glob.glob(f"{raw}/tpex_inst/*.json.gz")):
    d = os.path.basename(f)[:10]; i = di.get(d); x = load(f)
    if i is None or not x or not x.get("tables") or not x["tables"][0].get("data"): continue
    for row in x["tables"][0]["data"]:
        if len(row) >= 24:  # foreign total, trust, dealer total, all three
            put(i, row[0], foreign=num(row[10]), trust=num(row[13]), dealer=num(row[22]), inst_total=num(row[23]))
        elif len(row) >= 16:  # older layout: foreign, trust, dealer, total
            put(i, row[0], foreign=num(row[4]), trust=num(row[7]), dealer=num(row[-2]) if len(row) > 16 else num(row[10]), inst_total=num(row[-1]))
    have["tpex_inst"][i] = True

for f in sorted(glob.glob(f"{raw}/twse_margin/*.json.gz")):
    d = os.path.basename(f)[:10]; i = di.get(d); x = load(f)
    if i is None or not x or x.get("stat") != "OK": continue
    tab = next((t for t in x.get("tables", []) if "彙總" in t.get("title", "") and t.get("data")), None)
    if tab is None: continue
    for row in tab["data"]:
        put(i, row[0], margin_bal=num(row[6]), short_bal=num(row[12]))
    have["twse_margin"][i] = True

for f in sorted(glob.glob(f"{raw}/tpex_margin/*.json.gz")):
    d = os.path.basename(f)[:10]; i = di.get(d); x = load(f)
    if i is None or not x or not x.get("tables") or not x["tables"][0].get("data"): continue
    for row in x["tables"][0]["data"]:
        put(i, row[0], margin_bal=num(row[6]), short_bal=num(row[14]))
    have["tpex_margin"][i] = True

# monthly revenue (thousand NT$), placed on the first trading day after the 10th of the following month
REV = np.full((T, K), np.nan)
cell = re.compile(r"<tr align=right><td align=center>([0-9A-Z]{4,6})</td><td align=left>[^<]*</td><td nowrap>\s*([-0-9,]+)</td>")
rev_rows = {}
for f in sorted(glob.glob(f"{raw}/revenue/*.html.gz")):
    m = os.path.basename(f)[:7]
    html = gzip.open(f).read().decode("big5", errors="ignore")
    for t, v in cell.findall(html):
        rev_rows.setdefault(m, {})[t] = num(v)
months = sorted(rev_rows)
for m in months:
    y, mm = int(m[:4]), int(m[5:])
    ny, nm = (y + 1, 1) if mm == 12 else (y, mm + 1)
    avail = f"{ny:04d}-{nm:02d}-11"
    i = next((k for k, d in enumerate(dates) if d >= avail), None)
    if i is None: continue
    for t, v in rev_rows[m].items():
        j = tj.get(t)
        if j is not None: REV[i, j] = v
np.savez_compressed(sys.argv[3], dates=np.array(dates), ticks=np.array(ticks), revenue=REV, rev_months=np.array(months),
                    **P, **{f"have_{k}": v for k, v in have.items()})
print({k: int(v.sum()) for k, v in have.items()}, "revenue months", len(months))
