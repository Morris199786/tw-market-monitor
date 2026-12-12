import json, sys, time, os, urllib.request, numpy as np
mk = sys.argv[1]
STEP = int(sys.argv[2]) if len(sys.argv) > 2 else 1
dates = [d for d in np.load('/tmp/nm/dev_fix.npz', allow_pickle=True)['dates'] if '2019-01-01' <= str(d) <= '2022-12-31']
dates = [d for k, d in enumerate(dates) if k == 0 or str(d)[:7] != str(dates[k-1])[:7] or str(d)[8:] in ('15','16','17')] if STEP == 0 else dates[::STEP]
out = f'/tmp/nm/margin/{mk}.jsonl'
done = set()
if os.path.exists(out): done = {json.loads(l)['d'] for l in open(out)}
f = open(out, 'a')
for d in map(str, dates):
    if d in done: continue
    y, m, dd = d.split('-')
    url = (f"https://www.twse.com.tw/rwd/zh/marginTrading/MI_MARGN?date={y}{m}{dd}&selectType=ALL&response=json" if mk == 'twse'
           else f"https://www.tpex.org.tw/www/zh-tw/margin/balance?date={y}%2F{m}%2F{dd}&response=json")
    for k in range(4):
        try:
            j = json.loads(urllib.request.urlopen(url, timeout=30).read())
            if mk == 'twse':
                t = [t for t in j['tables'] if t.get('fields') and t['fields'][0] == '代號'][0]
                rows = [[r[0], r[7], r[15]] for r in t['data']]
            else:
                rows = [[r[0], r[9], r[19]] for r in j['tables'][0]['data']]
            f.write(json.dumps(dict(d=d, rows=rows), ensure_ascii=False) + '\n'); f.flush(); break
        except Exception as e:
            print(d, 'err', e, flush=True); time.sleep(120 * (k + 1))
    time.sleep(15)
print('finished', flush=True)
