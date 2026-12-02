"""Archive FinMind TX foreign institutional open interest; no model changes."""
import json
import os
import time
from datetime import date, timedelta, datetime
from pathlib import Path
from urllib.request import urlopen, Request
from urllib.parse import urlencode
from zoneinfo import ZoneInfo

DEST = Path("data/history/foreign-futures-tx.json")
START = date(2021, 1, 1)
URL = "https://api.finmindtrade.com/api/v4/data"
DATASET = "TaiwanFuturesInstitutionalInvestors"

def fetch(start, end):
    query = dict(dataset=DATASET, data_id="TX", start_date=str(start), end_date=str(end))
    token = os.environ.get("FINMIND_TOKEN", "").strip()
    if token:
        query["token"] = token
    for attempt in range(4):
        try:
            with urlopen(Request(URL+"?"+urlencode(query), headers={"User-Agent":"TW-market-monitor/1.0"}), timeout=90) as response:
                obj = json.load(response)
            if obj.get("status") != 200 or not isinstance(obj.get("data"), list):
                raise ValueError("FinMind unsuccessful response")
            out = {}
            for row in obj["data"]:
                if str(row.get("institutional_investors","")).strip() not in ("外資","外資及陸資","外資及陸資(不含外資自營商)"):
                    continue
                day = date.fromisoformat(row["date"])
                if not start <= day <= end:
                    raise ValueError("Unexpected date")
                long = int(row["long_open_interest_balance_volume"])
                short = int(row["short_open_interest_balance_volume"])
                if min(long, short) < 0:
                    raise ValueError("Negative gross position")
                val = {"long":long,"short":short,"net":long-short}
                if str(day) in out and out[str(day)] != val:
                    raise ValueError("Conflicting duplicate foreign position")
                out[str(day)] = val
            return out
        except Exception as exc:
            print(f"Fetch {start} to {end}: {type(exc).__name__}", flush=True)
            if attempt == 3:
                raise RuntimeError("FinMind fetch failed") from None
            time.sleep(2**attempt)
def main():
    today = datetime.now(ZoneInfo("Asia/Taipei")).date()
    old = json.loads(DEST.read_text()) if DEST.exists() else {}
    rows = old.get("rows", {})
    if not isinstance(rows, dict):
        raise ValueError("Invalid archive")
    # Use the existing TWSE calendar, not weekdays, for completeness checking.
    expected = set()
    for path in (Path("data/history/monitor-funds-2008-2023.json"),Path("data/market_monitor.json")):
        obj = json.loads(path.read_text())
        for r in (obj if isinstance(obj,list) else obj["rows"]):
            day = date.fromisoformat(r["date"])
            if START <= day <= today:
                expected.add(str(day))
    if not expected or min(expected) > "2021-01-04":
        raise ValueError("Historical trading calendar unavailable")
    due = (expected - rows.keys()) | {d for d in expected if d >= str(today-timedelta(days=14))}
    # Query month-sized windows, including today even if TWSE calendar is not refreshed.
    months = {d[:7] for d in due} | {str(today)[:7]}
    for month in sorted(months):
        start = date.fromisoformat(month+"-01")
        end = min(today,(start.replace(day=28)+timedelta(days=4)).replace(day=1)-timedelta(days=1))
        batch = fetch(start,end)
        if not batch and any(start <= date.fromisoformat(d) <= end for d in expected):
            raise RuntimeError("Empty result for trading month "+month)
        rows.update(batch)
        print(month, len(batch), flush=True)
        time.sleep(0.6)
    missing = sorted(expected-rows.keys())
    payload = {"schema":1,"source":URL,"dataset":DATASET,"data_id":"TX","institution":"foreign","unit":"contracts","start_date":str(START),"as_of_date":max(rows,default=None),"count":len(rows),"complete_through_calendar":not missing,"missing_dates":missing,"rows":dict(sorted(rows.items()))}
    if not rows:
        raise RuntimeError("No foreign futures data")
    DEST.parent.mkdir(parents=True,exist_ok=True)
    tmp = DEST.with_suffix(".tmp")
    tmp.write_text(json.dumps(payload,ensure_ascii=False,separators=(",",":"))+"\n")
    tmp.replace(DEST)
    print("ARCHIVE",len(rows),"latest",max(rows),"missing",len(missing),flush=True)
    if missing:
        raise SystemExit("Trading dates missing; partial archive must be preserved and retried")
if __name__ == "__main__":
    main()
