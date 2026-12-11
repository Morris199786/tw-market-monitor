"""Score on day t must not change when every row after t is removed."""
import json, sys
import numpy as np
sys.path.insert(0, __file__.rsplit('/', 1)[0])
from model import load, build

D = load(sys.argv[1]); master = json.load(open(sys.argv[2]))["stocks"]
full = build(D, "all", master)
rng = np.random.default_rng(0)
for t in sorted(rng.choice(np.arange(130, len(D["dates"]) - 1), 6, replace=False)):
    cut = {k: (v[: t + 1] if isinstance(v, np.ndarray) and v.shape[:1] == (len(D["dates"]),) else v) for k, v in D.items()}
    cut["dates"] = D["dates"][: t + 1]
    part = build(cut, "all", master)
    for key in ("score", "rank_pct", "ma20", "ma60", "vol60", "pool", "adjf"):
        a, b = full[key][t], part[key][t]
        same = np.array_equal(np.isnan(a), np.isnan(b)) if a.dtype.kind == "f" else np.array_equal(a, b)
        if a.dtype.kind == "f": same = same and np.allclose(np.nan_to_num(a), np.nan_to_num(b), rtol=1e-9, atol=1e-12)
        assert same, (D["dates"][t], key)
    print("OK", D["dates"][t])
