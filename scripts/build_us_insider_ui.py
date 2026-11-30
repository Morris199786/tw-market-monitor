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
    # Plain fallback is split by byte size; never publish the full uncompressed payload.
    fallback={k:v for k,v in slim.items() if k not in ("transactions","sales")}
    fallback["ui_row_shards"]={}
    for key in ("transactions","sales"):
        chunks=[]; batch=[]; size=2
        for row in slim[key]:
            n=len(encode(row))+1
            if n>8*1024*1024: raise ValueError("Oversized transaction row")
            if batch and size+n>8*1024*1024:
                chunks.append(batch);batch=[];size=2
            batch.append(row);size+=n
        if batch: chunks.append(batch)
        files=[]; restored=[]
        for i,chunk in enumerate(chunks):
            blob=encode(chunk); sha=hashlib.sha256(blob).hexdigest()[:20]
            path=f"ui_rows/{key}-{i}.json"
            write(root/path,blob);files.append({"file":path,"version":sha,"count":len(chunk)})
            restored.extend(json.loads((root/path).read_bytes()))
        assert restored==slim[key]
        fallback["ui_row_shards"][key]=files
    write(root/"ui_latest.json",encode(fallback))
    for p in [root/"ui_latest.json",root/"ui_latest.json.gz",*root.glob("ui_rows/*.json"),*root.glob("ui_prices/*.json")]:
        if p.stat().st_size>=24*1024*1024: raise ValueError(f"UI file exceeds hosting safety limit: {p}")
    write(root/"ui_manifest.json",encode({"version":version,"updated_at":d["updated_at"]}))
    print("UI_SPLIT",json.dumps({"original_gzip":len(original),"ui_gzip":len(compressed),"ui_plain":len(encode(slim)),"price_shards":len(slim["price_shards"]),"transactions":len(slim["transactions"]),"sales":len(slim["sales"])}))
if __name__=="__main__":build()
