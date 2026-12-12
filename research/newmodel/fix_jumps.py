"""Patch unadjusted corporate actions: a pooled stock whose adjusted close moves more than 22% in one day (impossible under
the 10% daily limit) with no event on file is treated as a missed ex-rights day. The adjusted series is made continuous
(that day's adjusted return set to 0) and holders get a value-preserving cash credit (prior close - close), the same fallback
prep.py uses for events without explicit terms. Usage: python fix_jumps.py <in.npz> <out.npz> <log.json>"""
import json, sys, numpy as np
z = dict(np.load(sys.argv[1], allow_pickle=True)); C = z["C"]; adj = z["adj"].copy(); dates = list(z["dates"]); ticks = list(z["ticks"])
ev = z["events"]; have = {(int(a), int(b)) for a, b in ev[:, :2]} if len(ev) else set()
V = z["V"]; val = C * V; fixes = []
for j in range(C.shape[1]):
    a = adj[:, j]; first = np.argmax(np.isfinite(a))
    for i in range(first + 6, len(a)):                      # skip the first trading days (no price limit after listing)
        p = i - 1
        while p > 0 and not np.isfinite(a[p]): p -= 1
        if not (np.isfinite(a[i]) and np.isfinite(a[p])) or (i, j) in have: continue
        if i - p > 1: continue                               # resumed after a halt: price limits may not apply
        r = a[i] / a[p] - 1
        if abs(r) > 0.22:
            f = a[i] / a[p]; adj[i:, j] = adj[i:, j] / f
            fixes.append(dict(date=dates[i], ticker=ticks[j], move=round(float(r), 3), prev_close=float(C[p, j]), close=float(C[i, j])))
add = np.array([(dates.index(x["date"]), ticks.index(x["ticker"]), 1.0, x["prev_close"] - x["close"], 0.0) for x in fixes], float).reshape(-1, 5)
z["adj"] = adj; z["events"] = np.vstack([ev, add]) if len(ev) else add
np.savez_compressed(sys.argv[2], **z)
json.dump(fixes, open(sys.argv[3], "w"), ensure_ascii=False, indent=1)
print(len(fixes), "fixes"); [print(x) for x in fixes]
