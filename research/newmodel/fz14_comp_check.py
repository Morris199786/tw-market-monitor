"""FZ14 component diagnostics on dev period (2019-2022 only; index truncated at 2022-12-30)."""
import json, sys, numpy as np, pandas as pd
comp = json.load(open(sys.argv[1]))
funds = json.load(open('data/history/monitor-funds-2008-2023.json'))
idx = pd.Series({r['date']: r['index'] for r in funds if r['date'] <= '2022-12-30'}).sort_index()
rows = []
for d, r in comp.items():
    if d < '2019-01-02' or d > '2022-12-30': continue
    c = r['comp']; row = {'date': d, 'score': r['score'], **c}
    row['fut_any'] = c.get('futuresWarning', 0)
    row['dd120'] = r['dd']; row['pct20'] = r['pct20']
    rows.append(row)
df = pd.DataFrame(rows).set_index('date').sort_index()
pos = {d: i for i, d in enumerate(idx.index)}
v = idx.values
def fwd(d, n):
    i = pos[d]; return v[i+n]/v[i]-1 if i+n < len(v) else np.nan
def back(d, n):
    i = pos[d]; return v[i]/v[i-n]-1 if i-n >= 0 else np.nan
for n in (5, 20, 60): df[f'f{n}'] = [fwd(d, n) for d in df.index]
df['b20'] = [back(d, 20) for d in df.index]
cols = ['speed', 'foreign', 'breadth', 'price', 'memory', 'sequence', 'foreignZBonus', 'fut_any', 'score']
out = {'n_days': len(df), 'mean_contrib': {}, 'spearman': {}, 'active': {}}
for c in cols:
    out['mean_contrib'][c] = round(float(df[c].mean()), 2)
    out['spearman'][c] = {k: round(float(df[c].corr(df[k], method='spearman')), 3) for k in ['b20', 'f5', 'f20', 'f60']}
    hi = df[c] >= df[c].quantile(0.8) if c in ('speed', 'score') else df[c] > 0
    if c in ('foreign', 'breadth', 'price'):
        hi = df[c] >= (25 if c == 'foreign' else 20) * 0.75
    sub, rest = df[hi], df[~hi]
    out['active'][c] = {'days': int(hi.sum()),
        'f20_on': round(float(sub.f20.mean())*100, 2), 'up20_on': round(float((sub.f20 > 0).mean())*100),
        'f20_off': round(float(rest.f20.mean())*100, 2), 'crash20_on': round(float((sub.f20 < -.05).mean())*100),
        'crash20_off': round(float((rest.f20 < -.05).mean())*100),
        'f60_on': round(float(sub.f60.mean())*100, 2)}
# contribution of each component on defense days (score>=70)
dfn = df[df.score >= 70]
out['defense_days'] = len(dfn)
out['defense_mix'] = {c: round(float(dfn[c].mean()), 1) for c in cols}
json.dump(out, open(sys.argv[2], 'w'), ensure_ascii=False, indent=1)
df.to_pickle('/tmp/nm/fz14_comp_df.pkl')
print(json.dumps(out, ensure_ascii=False, indent=1))
