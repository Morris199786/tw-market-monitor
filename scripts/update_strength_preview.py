"""One intraday J1 snapshot; never overwrite completed-close trend data."""
from datetime import time
from sources import ROOT, load_json, save_json, now_tpe, n
from stock_trend_history import completed_sessions, ensure_close_history
from update_heatmap import get_mis_batch_with_retry, fetch_index_quotes
from update_stock_trend import build_trends
import update_stock_detail as detail

def main():
    now=now_tpe()
    if now.weekday()>=5 or not time(13,20)<=now.time()<time(13,30):
        print("PREVIEW_SKIP outside trading preview window",now.isoformat())
        return
    today=now.date().isoformat()
    compact=today.replace("-","")
    old=load_json(ROOT/"data/strength_preview.json",{})
    if old.get("as_of_date")==today and old.get("price_mode")=="intraday_preview":
        print("PREVIEW_SKIP already captured",today)
        return
    sectors=load_json(ROOT/"data/sectors.json",{}).get("sectors",[])
    ids=sorted({str(s["ticker"]) for g in sectors for s in g["stocks"]})
    master=load_json(ROOT/"data/master.json",{}).get("stocks",{})
    channels=[]
    for k in ids:
        m=master.get(k,{}).get("market")
        channels.extend([f"tse_{k}.tw"] if m=="twse" else [f"otc_{k}.tw"] if m=="tpex" else [f"tse_{k}.tw",f"otc_{k}.tw"])
    quotes={}
    for i in range(0,len(channels),100):
        for row in get_mis_batch_with_retry(channels[i:i+100]).get("msgArray",[]):
            k=str(row.get("c",""))
            if k not in ids or str(row.get("d","")).replace("-","").replace("/","")!=compact:continue
            price=n(row.get("z")); lots=n(row.get("v"))
            stamp=str(row.get("t",""))
            if price<=0 or lots<=0 or not ("09:00:00"<=stamp<"13:30:00"):continue
            # MIS v is cumulative lots; official history is in shares.
            quotes[k]={"price":price,"volume":lots*1000,"quote_time":stamp,"high":n(row.get("h")),"low":n(row.get("l"))}
    index=fetch_index_quotes().get("twse",{})
    if index.get("date")!=compact or not index.get("live") or not ("13:20:00"<=str(index.get("time",""))<"13:30:00"):
        print("PREVIEW_SKIP no fresh intraday index (holiday or unavailable)",today)
        return
    if len(quotes)<.95*len(ids):
        raise RuntimeError(f"Preview quote coverage insufficient: {len(quotes)}/{len(ids)}")
    if now_tpe().date().isoformat()!=today or now_tpe().time()>=time(13,30):
        raise RuntimeError("Preview collection exceeded pre-close window")
    captured=now_tpe().isoformat(timespec="seconds")
    dates=completed_sessions(29,now=now)
    if dates[-1]>=today:raise RuntimeError("Preview history contains current session")
    rows=ensure_close_history(29,dates=dates)
    benchmark=detail.fetch_taiex(dates)
    benchmark[today]=index["price"]
    data=build_trends(rows+[{"date":today,"stocks":quotes}],benchmark_prices=benchmark)
    data.update(price_mode="intraday_preview",captured_at=captured,quote_coverage=len(quotes),quote_universe=len(ids))
    data["benchmark"]["source"]="TWSE FMTQIK + same-day MIS index"
    save_json(ROOT/"data/strength_preview.json",data)
    print("PREVIEW_PUBLISHED",today,captured,data["strength_model"],len(quotes))
if __name__=="__main__":main()
