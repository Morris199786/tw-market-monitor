# FZ14 light rule – frozen 2026-12-13 (chosen by Morris), before any 2016–18 look

## Frozen rule
- Score: current FZ14 base score unchanged (assets/fz14-core.js buildTwRisk; speed .35, foreign .25, breadth .2, price .2, memory, sequence, extreme-foreign bonus). Futures layer not part of this test.
- Red ON: score >= 65 (unchanged).
- Red OFF: score < 60 AND TAIEX close > its 60-day simple moving average (new).
- Developed only on 2008-07..2015-12. 58 combinations tried (fz_light_grid.py: 48 grid + 10 neighbours), plus earlier component/indicator tests (fz_variants.py).

## 2008–15 development result (11 OTC drops >=10%, zigzag 10%)
| | avg OTC drop at first red | share of drop days red | false alarms | red days |
|---|---|---|---|---|
| current (off: score<60) | -6.8% | 54% | 23 | 25% |
| frozen (off: score<60 & TAIEX>MA60) | -5.1% | 67% | 15 | 39% |
False alarm = red start not followed by a further >=5% OTC fall within 30 trading days.

## Proposed one-time check on 2016-01..2018-12 (same definitions, OTC 10% zigzag events in that period)
Pass if the frozen rule is better than the current rule on all three: avg drop at first red (less negative or equal), share of drop days red (higher), false alarms (fewer or equal).
Also reported, not pass/fail: red days share, OTC annualised return on red vs not-red days.

## Amendment 2026-12-13 04:37Z (Morris chose "加月線降級，一起驗證"), still before any 2016–18 look
- Added state REBOUND: from RED, when score < 60 AND TAIEX > MA20 (but OFF condition not met) -> REBOUND. From REBOUND, score >= 65 -> RED again; score < 60 AND TAIEX > MA60 -> OFF.
- 2008–15 result of REBOUND state: 22 entries, 13 back to RED within 20 days, OTC ann. return in REBOUND -5.5% (RED -34%, OFF +25%).
- Pass/fail on 2016-01..2018-12 (one run): "light on" = RED or REBOUND; it must not be worse than current rule on all three (avg drop at first red, share of drop days lit, false alarms).
- Rebound check (reported as a separate yes/no, as agreed on the card): OTC annualised return during REBOUND state > 0.
- Events: OTC 10% zigzag drops whose peak is in 2016-01..2018-12. Inputs cut at 2018-12-31. Futures layer not used.

## 2016–18 one-time check – run 2026-12-13 04:37Z (result: research/newmodel/fz_validate_1618.py, fz_validate_1618.json)
- Morris then (04:37:05Z, arriving after the run) chose to keep the MA60-only version (no MA20 rebound state). The three pass metrics are identical for both versions, because "lit" = not OFF and the OFF condition is the same.
- 3 OTC >=10% drops in 2016–18. avg drop at first light: current -3.7%, frozen -3.7% (equal); share of drop days lit: 20% -> 22%; false alarms 17 -> 13. Pre-registered three-way test: PASS (margins small, 3 events).
- Not pass/fail but important: OTC ann. return while lit was positive in 2016–18 (current lit +21%, not lit -4%; frozen RED +26%, OFF -10%). The light did not separate good from bad periods in this window.
