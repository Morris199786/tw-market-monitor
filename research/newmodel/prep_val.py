"""Validation panel (opened once with Morris's OK on 2026-12-12): dev_fix panel (2018-05..2022-12) + 2023-2024 from p2023_2024.
The 2023+ segment is built by prep.py (overlap from 2022-11-01) and chained to the dev adjusted prices on 2022-12-30.
Usage: python prep_val.py <vcpz root> <dev_fix.npz> <out.npz>"""
import sys, json, tempfile, numpy as np
sys.path.insert(0, __file__.rsplit('/', 1)[0])
import prep
root, devp, out = sys.argv[1:4]
prep.DEV_END = "2024-12-31"; prep.PERIODS = [("p2023_2024", "2022-11-01", "2024-12-31")]
ex = tempfile.NamedTemporaryFile("w", suffix=".json", delete=False); ex.write("[]"); ex.close()
seg = tempfile.mktemp(suffix=".npz"); prep.main(root, seg, ex.name)
A = dict(np.load(devp, allow_pickle=True)); B = dict(np.load(seg, allow_pickle=True))
da, db = list(map(str, A["dates"])), list(map(str, B["dates"]))
J = "2022-12-30"; jb = db.index(J); keep = [i for i, d in enumerate(db) if d > J]
ticks = sorted(set(map(str, A["ticks"])) | set(map(str, B["ticks"]))); ti = {t: k for k, t in enumerate(ticks)}
ta = [ti[str(t)] for t in A["ticks"]]; tb = [ti[str(t)] for t in B["ticks"]]
T = len(da) + len(keep); K = len(ticks); out_ = {}
for f in ("O", "H", "L", "C", "V", "adj"):
    M = np.full((T, K), np.nan); M[: len(da)][:, ta] = A[f]
    bb = B[f][keep]
    if f == "adj":  # chain: scale the new segment so it equals the dev series on the junction day
        ja = da.index(J); s = np.ones(B[f].shape[1])
        for k, col in enumerate(tb):
            a0 = M[ja, col]; b0 = B[f][jb, k]
            if np.isfinite(a0) and np.isfinite(b0) and b0 > 0: s[k] = a0 / b0
        bb = bb * s
    M[len(da):][:, tb] = bb; out_[f] = M
ia, ib = A["index"], B["index"]; sc = ia[da.index(J)] / ib[jb]
out_["index"] = np.concatenate([ia, ib[keep] * sc]); out_["fz14"] = np.concatenate([A["fz14"], B["fz14"][keep]])
remap = {k: n for k, n in enumerate(keep)}
def shift(arr, colmap, rowoff, rows=None):
    r = []
    for x in arr:
        i, j = int(x[0]), int(x[1])
        if rows is not None:
            if i not in rows: continue
            i = rows[i] + rowoff
        r.append([i, colmap[j], *x[2:]])
    return np.array(r, float).reshape(-1, arr.shape[1] if len(arr) else 5)
out_["events"] = np.vstack([shift(A["events"], ta, 0), shift(B["events"], tb, len(da), remap)])
out_["limits"] = np.vstack([shift(A["limits"], ta, 0), shift(B["limits"], tb, len(da), remap)])
mk = {str(t): str(m) for t, m in zip(A["ticks"], A["markets"])}; mk.update({str(t): str(m) for t, m in zip(B["ticks"], B["markets"]) if str(m)})
np.savez_compressed(out, dates=np.array(da + [db[i] for i in keep]), ticks=np.array(ticks), events=out_.pop("events"), limits=out_.pop("limits"),
                    markets=np.array([mk.get(t, "") for t in ticks]), **out_)
print("VAL PANEL", T, da[0], db[keep[-1]], "ticks", K, "index jump check", ia[da.index(J)], ib[jb], "fz missing 2023+", int(np.isnan(B["fz14"][keep]).sum()))
