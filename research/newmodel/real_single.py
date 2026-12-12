import json, sys, warnings; warnings.filterwarnings("ignore")
sys.path.insert(0, '/home/user/tw-market-monitor/research/newmodel')
import numpy as np
from factor_screen import D, master
from selection import rule_model
from sim import simulate
base = json.load(open('/tmp/nm/v3rep_6000000.json'))['params']; base.pop('rm'); base.pop('jump_th')
V = {"v2n": {}, "v3": dict(mom_w=0.5, same_exit=True)}
mok = np.load("/tmp/nm/margin_ok.npy") if len(sys.argv) > 3 else None
for v, rm in V.items():
    M = rule_model(D, master, jump_th=0, **rm)
    if mok is not None: M["margin_ok"] = mok
    for name, ex in [("原本", {}), ("滑價0.2%", dict(slip=0.002)), ("量5%", dict(vol_cap=0.05)), ("量2%", dict(vol_cap=0.02)), ("滑價0.1%+量5%", dict(slip=0.001, vol_cap=0.05)), ("滑價0.2%+量5%", dict(slip=0.002, vol_cap=0.05))] + ([("融資名單", dict(margin_filter=True)), ("全部", dict(slip=0.002, vol_cap=0.05, margin_filter=True))] if mok is not None else []):
        r = simulate(D, M, {**base, **ex, "capital": 6e6}, start="2019-01-02", record=True)
        vc = [t for t in r["trades"] if t["side"] == "vol_cap"]
        print(v, name, "CAGR", round(r["cagr"] * 100, 1), "MDD", round(r["mdd"] * 100, 1), {y: round(x["ret"] * 100) for y, x in r["years"].items()}, "vol_cap次數", len(vc), flush=True)
