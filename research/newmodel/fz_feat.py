# FZ14 base-score rebuild in Python with switchable/added components. Inputs cut at END (default 2015-12-31).
import json, sys, numpy as np
END = sys.argv[2] if len(sys.argv) > 2 else '2015-12-31'
H = 'data/history/'
_fm = {r['date']: r for r in json.load(open(H+'monitor-funds-2008-2023.json')) + json.load(open('data/market_monitor.json'))['rows']}  # same merge as the site
F = [_fm[k] for k in sorted(_fm) if k <= END]
B = {r['date']: r for r in json.load(open(H+'monitor-breadth-2008-2023.json'))['all'] + json.load(open('data/market_breadth.json'))['series']['all'] if r['date'] <= END}
cl = lambda x: max(0.0, min(100.0, x))
d = [f['date'] for f in F]; n = len(d)
idx = np.array([f['index'] for f in F], float)
mar = np.array([f.get('margin') or np.nan for f in F], float)
rets = np.r_[np.nan, idx[1:]/idx[:-1]-1]
out = {}
import bisect
SX = [r for r in json.load(open('data/history/sox-history.json'))['rows'] if r.get('close')]
SXd = [r['date'] for r in SX]; SXc = np.array([r['close'] for r in SX], float)
def sox_risk(tdate):
    k = bisect.bisect_left(SXd, tdate) - 1      # last US session strictly before the Taiwan date (closed before TW open)
    if k < 60: return 0.0, 0.0
    dd = 100*(1-SXc[k]/SXc[k-59:k+1].max()); r5 = 100*(SXc[k]/SXc[k-5]-1)
    return cl(100*(dd-5)/20), cl(100*(-r5-3)/12)
for i in range(n):
    f = F[i]; b = B.get(d[i])
    if i < 125 or not b or not b.get('complete') or b.get('pct20') is None or f.get('foreign_light') not in ('normal','yellow','red'):
        continue
    bw = [B.get(d[j]) for j in range(i-10, i+1)]
    if not all(x and x.get('complete') and x.get('pct20') is not None for x in bw): continue
    fw = F[i-4:i+1]
    if not all(x.get('foreign_light') in ('normal','yellow','red') for x in fw): continue
    hi = idx[i-119:i+1].max(); dd = 100*(1-idx[i]/hi)
    drop5 = bw[-6]['pct20']-b['pct20']; drop10 = bw[0]['pct20']-b['pct20']
    warn = sum(x['foreign_light'] in ('yellow','red') for x in fw); red = sum(x['foreign_light']=='red' for x in fw)
    c = dict(
        speed=cl(100*max((drop5-5)/25, (drop10-8)/35)),
        foreign=cl(max(100*(warn-1)/4, 100*(red-.2)/3)),
        breadth=cl(100*(60-b['pct20'])/45),
        price=cl(100*(dd-1)/13),
    )
    # candidate indicators (thresholds fixed a priori, not tuned)
    ma60 = idx[i-59:i+1].mean(); ma200 = idx[max(0,i-199):i+1].mean()
    c['trend60'] = cl(100*(1-idx[i]/ma60)/0.08)          # 0 at/above MA60, 100 at 8% below
    c['trend200'] = cl(100*(1-idx[i]/ma200)/0.10)        # 0 at/above MA200, 100 at 10% below
    vol = np.nanstd(rets[i-19:i+1])*np.sqrt(245)*100
    c['vol'] = cl(100*(vol-15)/25)                       # 15% ann vol ->0, 40% ->100
    m20 = 100*(mar[i]/mar[i-20]-1) if np.isfinite(mar[i]) and np.isfinite(mar[i-20]) else np.nan
    i20 = 100*(idx[i]/idx[i-20]-1)
    c['margin_up_in_fall'] = cl(100*(m20-i20)/10) if np.isfinite(m20) and i20 < 0 else 0.0  # retail adding margin while index falls
    c['margin_drop'] = cl(100*(-m20-3)/12) if np.isfinite(m20) else 0.0                     # deleveraging
    nets = [B.get(d[j]) for j in range(i-9, i+1)]
    ad = np.mean([x['net']/x['universe'] for x in nets])*100
    c['ad10'] = cl(100*(-ad-2)/15)                       # avg daily net breadth worse than -2% of universe
    c['pct60'] = cl(100*(55-(b.get('pct60') or 55))/45)
    c['sox_dd60'], c['sox_r5'] = sox_risk(d[i])
    out[d[i]] = dict(index=f['index'], c=c, foreign_raw=f['foreign'], warn5=warn, drop5=drop5)
json.dump(out, open(sys.argv[1], 'w'))
print(len(out), min(out), max(out))
