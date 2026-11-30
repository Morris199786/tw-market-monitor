"""Build lossless UI transaction view and versioned, on-demand stock price shards."""
import gzip, hashlib, json, pathlib, re
ROOT=pathlib.Path("data/us_insider")
def encode(x):
    return json.dumps(x,ensure_ascii=False,allow_nan=False,separators=(",",":")).encode()
def write(p,b):
    p.parent.mkdir(parents=True,exist_ok=True)
    tmp=p.with_suffix(p.suffix+".tmp");tmp.write_bytes(b);tmp.replace(p)
def build(root=ROOT):
    original=(root/"latest.json.gz").read_bytes()
    d=json.loads(gzip.decompress(original))
    version=hashlib.sha256(original).hexdigest()[:20]
    # Keep every transaction and every field; remove only unused bulk sections.
    slim={k:v for k,v in d.items() if k not in ("prices","backtest","quarantine")}
    slim["prices"]={t:rows[-1:] for t,rows in d["prices"].items()}
    slim["ui_version"]=version
    slim["price_shards"]={}
    for t,rows in d["prices"].items():
        if not re.fullmatch(r"[A-Z0-9.\-]+",t):raise ValueError("Unsafe ticker")
        blob=encode({"ticker":t,"rows":rows})
        sha=hashlib.sha256(blob).hexdigest()[:20]
        path="ui_prices/"+t+".json"
        write(root/path,blob)
        assert json.loads((root/path).read_bytes())["rows"]==rows
        slim["price_shards"][t]={"file":path,"version":sha,"count":len(rows),"last":rows[-1]["date"] if rows else None}
    compressed=gzip.compress(encode(slim),mtime=0)
    assert json.loads(gzip.decompress(compressed))==slim
    assert slim["transactions"]==d["transactions"] and slim["sales"]==d["sales"]
    write(root/"ui_latest.json.gz",compressed)
    # Plain JSON fallback for browsers without DecompressionStream.
    write(root/"ui_latest.json",encode(slim))
    write(root/"ui_manifest.json",encode({"version":version,"updated_at":d["updated_at"]}))
    print("UI_SPLIT",json.dumps({"original_gzip":len(original),"ui_gzip":len(compressed),"ui_plain":len(encode(slim)),"price_shards":len(slim["price_shards"]),"transactions":len(slim["transactions"]),"sales":len(slim["sales"])}))
if __name__=="__main__":build()
