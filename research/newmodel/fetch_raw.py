"""Backfill raw per-stock chip data (institutional flows, margin balances) and monthly revenue from the official sites.
Raw responses are kept gzip-compressed, one file per day; reruns skip files that exist.
Usage: python fetch_raw.py <calendar> <out_dir> <twse|tpex|revenue|twse_inst|twse_margin|tpex_inst|tpex_margin> [start] [end]
<calendar>: the price panel (.npz) or data/history/monitor-breadth-2008-2023.json (TWSE trading days).
BUDGET (seconds, env) stops the run cleanly so a CI job can save its progress."""
import gzip, json, os, sys, time, urllib.request
import numpy as np

cal = sys.argv[1]
dates = [str(x) for x in np.load(cal)["dates"]] if cal.endswith(".npz") else [r["date"] for r in json.load(open(cal))["twse"]]
out = sys.argv[2]; which = sys.argv[3]
start = sys.argv[4] if len(sys.argv) > 4 else "2018-11-01"; end = sys.argv[5] if len(sys.argv) > 5 else "2022-12-30"
dates = [d for d in dates if start <= d <= end]
T0 = time.time(); BUDGET = float(os.environ.get("BUDGET", 1e9))
UA = {"User-Agent": "Mozilla/5.0 (research backfill)"}

def get(url, tries=4):
    for k in range(tries):
        try:
            with urllib.request.urlopen(urllib.request.Request(url, headers=UA), timeout=40) as r: return r.read()
        except Exception as e:
            print("retry", url, e, flush=True); time.sleep(60 * (k + 1))  # the sites throttle bursts: back off politely
    return None

def save(path, body):
    os.makedirs(os.path.dirname(path), exist_ok=True)
    with gzip.open(path, "wb") as f: f.write(body)

def roc(d): y, m, dd = d.split("-"); return f"{int(y) - 1911}/{m}/{dd}"

JOBS = {
    "twse": [("twse_inst", lambda d: f"https://www.twse.com.tw/rwd/zh/fund/T86?date={d.replace('-', '')}&selectType=ALLBUT0999&response=json"),
             ("twse_margin", lambda d: f"https://www.twse.com.tw/rwd/zh/marginTrading/MI_MARGN?date={d.replace('-', '')}&selectType=ALL&response=json")],
    "quotes": [("twse_quote", lambda d: f"https://www.twse.com.tw/rwd/zh/afterTrading/MI_INDEX?date={d.replace('-', '')}&type=ALLBUT0999&response=json"),
               ("tpex_quote", lambda d: f"https://www.tpex.org.tw/www/zh-tw/afterTrading/dailyQuotes?date={d.replace('-', '/')}&response=json")],  # the old php endpoint now ignores the date
    "tpex": [("tpex_inst", lambda d: f"https://www.tpex.org.tw/web/stock/3insti/daily_trade/3itrade_hedge_result.php?l=zh-tw&se=EW&t=D&d={roc(d)}&o=json"),
             ("tpex_margin", lambda d: f"https://www.tpex.org.tw/web/stock/margin_trading/margin_balance/margin_bal_result.php?l=zh-tw&o=json&d={roc(d)}")],
}
ALL = {n: u for v in JOBS.values() for n, u in v}
if which in JOBS or which in ALL:
    todo = JOBS[which] if which in JOBS else [(which, ALL[which])]
    pause = float(os.environ.get("PAUSE", 6 if which.startswith("twse") else 2))
    for d in dates:
        if time.time() - T0 > BUDGET: print("BUDGET reached", d, flush=True); break
        for name, url in todo:
            p = f"{out}/{name}/{d}.json.gz"
            if os.path.exists(p): continue
            b = get(url(d))
            if b is not None: save(p, b)
            time.sleep(pause)
        if d.endswith("-01") or d[8:] < "04": print(which, d, flush=True)
elif which == "events":  # ex-rights/dividends and capital reductions over the whole range, month by month
    months = sorted({d[:7] for d in dates})
    for m in months:
        import calendar; a, b = f"{m}-01", f"{m}-{calendar.monthrange(int(m[:4]), int(m[5:]))[1]:02d}"; ra, rb = roc(a), roc(b)  # a real month end: the sites redirect on dates like 11-31
        for name, url in [("twse_ex", f"https://www.twse.com.tw/rwd/zh/exRight/TWT49U?startDate={a.replace('-', '')}&endDate={b.replace('-', '')}&response=json"),
                          ("twse_reduction", f"https://www.twse.com.tw/rwd/zh/reducation/TWTAUU?startDate={a.replace('-', '')}&endDate={b.replace('-', '')}&response=json"),
                          ("tpex_ex", f"https://www.tpex.org.tw/web/stock/exright/dailyquo/exDailyQ_result.php?l=zh-tw&d={ra}&ed={rb}&o=json"),
                          ("tpex_reduction", f"https://www.tpex.org.tw/www/zh-tw/bulletin/revivt?startDate={a.replace('-', '%2F')}&endDate={b.replace('-', '%2F')}&response=json")]:
            p = f"{out}/events/{name}_{m}.json.gz"
            if os.path.exists(p): continue
            b_ = get(url)
            if b_ is not None: save(p, b_)
            time.sleep(float(os.environ.get("PAUSE", 6)))
        print("events", m, flush=True)
elif which == "revenue":  # monthly revenue tables, published by the 10th of the next month
    months = sorted({d[:7] for d in dates})
    for m in months:
        if time.time() - T0 > BUDGET: print("BUDGET reached", m, flush=True); break
        y, mm = int(m[:4]) - 1911, int(m[5:])
        for mk in ("sii", "otc"):
            for kind in ("0", "1"):  # 0 = domestic companies, 1 = foreign (KY) companies
                p = f"{out}/revenue/{m}_{mk}_{kind}.html.gz"
                if os.path.exists(p): continue
                b = get(f"https://mopsov.twse.com.tw/nas/t21/{mk}/t21sc03_{y}_{mm}_{kind}.html")
                if b is not None: save(p, b)
                time.sleep(float(os.environ.get("PAUSE", 6)))
        print("revenue", m, flush=True)
print("DONE", which, flush=True)
