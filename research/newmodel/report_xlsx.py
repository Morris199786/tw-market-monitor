"""Write report_monthly.py output as an Excel workbook. Usage: python report_xlsx.py <report.json> <out.xlsx>"""
import json, sys
from openpyxl import Workbook
from openpyxl.styles import Font, PatternFill, Alignment
from openpyxl.utils import get_column_letter

R = json.load(open(sys.argv[1]))
wb = Workbook()
HEAD = PatternFill("solid", fgColor="DDE4EE"); GOOD = PatternFill("solid", fgColor="E3F1E3"); BAD = PatternFill("solid", fgColor="F6E0E0")

def sheet(title, cols, rows, note=None, color_col=None):
    ws = wb.create_sheet(title)
    r0 = 1
    if note:
        ws.cell(1, 1, note).font = Font(italic=True, color="555555"); r0 = 3
    for c, (h, _, _) in enumerate(cols, 1):
        x = ws.cell(r0, c, h); x.font = Font(bold=True); x.fill = HEAD; x.alignment = Alignment(wrap_text=True, vertical="center")
    for i, row in enumerate(rows, r0 + 1):
        for c, (_, key, fmt) in enumerate(cols, 1):
            v = row.get(key) if isinstance(row, dict) else row[c - 1]
            x = ws.cell(i, c, v)
            if fmt: x.number_format = fmt
        if color_col:
            v = row.get(color_col)
            if v is not None:
                for c in range(1, len(cols) + 1): ws.cell(i, c).fill = GOOD if v > 0 else BAD
    for c, (h, _, _) in enumerate(cols, 1):
        ws.column_dimensions[get_column_letter(c)].width = max(10, min(18, len(h) * 2 + 2))
    ws.freeze_panes = ws.cell(r0 + 1, 2)
    return ws

PCT = "0.0%"; P2 = "0.00%"; N1 = "0.0"; N0 = "0"
o = R["overall"]; p = R["params"]
ws = wb.active; ws.title = "摘要"
lines = [("期間", f"{R['start']} 至 {R.get('end', '2022-12-30')}（{'驗證期，只開一次' if R.get('end', '') > '2023' else '開發期'}）"), ("年化報酬", R["cagr"]), ("同期大盤年化", R.get("idx_cagr")), ("最大回撤", R["mdd"]),
         ("交易筆數", o["trades"]), ("勝率（交易賺錢的比例）", o["win"]), ("平均每筆報酬", o["avg"]), ("每筆報酬中位數", o["median"]),
         ("每筆超額報酬中位數（vs 同期大盤）", o["median_excess"]), ("贏同期大盤的交易比例", o["beat_index"]),
         ("平均持有天數（交易日）", o["days"]), ("持有天數中位數", o["days_median"]), ("賺錢交易平均", o["avg_win"]), ("虧錢交易平均", o["avg_loss"]),
         ("贏大盤的月份", f"{o['months_beat']} / {o['months']}"),
         ("設定", f"選股 v2；最多 {p['n']} 檔；連 {p['confirm']} 天前段才進場；前日收盤 +{p['limit_pct']*100:.0f}% 限價；停損 {p['stop']*100:.0f}%；"
                  f"漲 30% 前連 2 天破季線出場、之後破 10 日線；FZ14 水位 C，上限 {p['cap']*100:.0f}%；帳戶回撤 15% 降到 50%；"
                  f"防守解除：FZ14 <{p.get('def_off', 50)} 或大盤站上月線（{'有' if p.get('def_ma20') else '無'}），連 {p.get('def_days', 3)} 天；"
                  f"出場後冷卻 {p.get('cool', 20)} 天；張數{'四捨五入' if p.get('lot_round') == 'round' else '無條件捨去'}；"
                  f"排序：動能 {p.get('rm', {}).get('mom_w', 0)*100:.0f}% + 收盤位置；出場排名{'同買進分數' if p.get('rm', {}).get('same_exit') else '用動能與收盤位置平均'}；"
                  f"回撤保護解除：{'同防守解除規則' if p.get('guard_merge') else 'FZ14 <50 連 5 天'}；每檔最少 {p.get('min_slot', 300000)/1e4:.0f} 萬；"
                  f"連 2 次沒買到{'不冷卻' if p.get('cool_miss') == 0 else '冷卻'}"),
         ("注意", ("驗證期成績：參數在開發期定版後未再調整。" if R.get("end", "") > "2023" else "開發期成績，參數經過多次調整，實際表現要看驗證期。") + "交易成本：手續費 0.0399%、賣出交易稅 0.3%、融資利率 6.25%。")]
for i, (k, v) in enumerate(lines, 1):
    ws.cell(i, 1, k).font = Font(bold=True); x = ws.cell(i, 2, v)
    if isinstance(v, float): x.number_format = PCT if abs(v) < 5 else N1
    if k in ("平均持有天數（交易日）", "持有天數中位數"): x.number_format = N1
rk = R.get("risk")
if rk:
    extra = [("本金", f"{rk['capital']/1e4:,.0f} 萬 → 期末 {rk['final']/1e4:,.0f} 萬"),
             ("最大回撤期間", f"{rk['mdd_peak']} 高點 → {rk['mdd_trough']} 低點；{'回到前高 ' + rk['mdd_recovered'] if rk['mdd_recovered'] else '期末尚未回到前高'}"),
             ("贏大盤的月份比例", rk["month_beat_rate"]), ("贏大盤的年份", f"{rk['years_beat']} / {rk['years']}"),
             ("平均實際水位", rk["avg_exposure"]), ("平均持股檔數", round(rk["avg_names"], 1)),
             ("手續費／交易稅／融資利息（佔本金）", f"{rk['fee_pct']*100:.1f}% / {rk['tax_pct']*100:.1f}% / {rk['interest_pct']*100:.1f}%"),
             ("獲利因子（賺錢總額 ÷ 虧錢總額）", round(rk["profit_factor"], 2) if rk["profit_factor"] else None), ("賺賠比（平均賺 ÷ 平均賠）", round(rk["payoff"], 2)),
             ("前 5 大獲利交易佔總獲利", rk["top5_share"]), ("最賺的一檔", f"{rk['best_ticker']}，獲利約本金的 {rk['best_ticker_pnl_pct']*100:.0f}%"),
             ("拿掉最賺一檔後的年化", rk["cagr_ex_best"]), ("拿掉最賺三檔後的年化", rk["cagr_ex_top3"])]
    base = len(lines)
    for i, (k, v) in enumerate(extra, base + 1):
        ws.cell(i, 1, k).font = Font(bold=True); xx = ws.cell(i, 2, v)
        if isinstance(v, float): xx.number_format = PCT
    lines = lines + extra
ws.column_dimensions["A"].width = 34; ws.column_dimensions["B"].width = 110
ws.cell(len(lines) + 2, 1, "報酬最高的 10 筆交易").font = Font(bold=True)
for i, t in enumerate(o["top10_trades"], len(lines) + 3):
    ws.cell(i, 1, t["ticker"]); ws.cell(i, 2, f"{t['buy']} 買進 → {t['sell']} 賣出：{t['ret']*100:+.1f}%")

sheet("逐年", [("年份", "year", None), ("策略報酬", "ret", PCT), ("大盤", "index", PCT), ("贏大盤月數", "months_beat", N0), ("月數", "months", N0),
              ("交易數", "trades", N0), ("勝率", "win", PCT), ("平均報酬", "avg", PCT), ("報酬中位數", "median", PCT),
              ("超額中位數", "median_excess", PCT), ("贏大盤交易比例", "beat_index", PCT), ("平均持有天數", "days", N1),
              ("賺錢平均", "avg_win", PCT), ("虧錢平均", "avg_loss", PCT), ("漲30%以上交易比例", "big_winners", PCT),
              ("平均實際水位", "exposure", PCT), ("成本佔淨值", "cost_pct", PCT),
              ("贏大盤月份比例", "month_beat_rate", PCT), ("全年贏大盤", "beat_year", None), ("年內最大回撤", "mdd", PCT)], R["yearly"], note="2019 只含下半年" if R["start"] > "2019-06" else None)
sheet("逐月", [("月份", "month", None), ("策略報酬", "ret", PCT), ("大盤", "index", PCT), ("超額", "excess", PCT), ("月底回撤", "drawdown", PCT),
              ("平均實際水位", "exposure_avg", PCT), ("目標水位", "exposure_target", PCT), ("平均持股數", "holdings_avg", N1), ("FZ14 平均", "fz14_avg", N1),
              ("回撤保護天數", "guard_days", N0), ("出場交易數", "trades", N0), ("勝率", "win_rate", PCT), ("平均報酬", "avg_ret", PCT),
              ("報酬中位數", "median_ret", PCT), ("超額中位數", "median_excess", PCT), ("贏大盤交易比例", "beat_index_rate", PCT),
              ("平均持有天數", "avg_days", N1), ("賺錢平均", "avg_win", PCT), ("虧錢平均", "avg_loss", PCT), ("成本佔淨值", "cost_pct", P2)],
      R["monthly"], note="交易統計以當月出場的交易計算；綠 = 贏大盤，紅 = 輸大盤", color_col="excess")
sheet("水位_每日", [("前一日實際水位", "bucket", None), ("天數", "days", N0), ("佔比", "share", PCT), ("策略日均報酬", "strat_daily", P2),
                   ("大盤日均報酬", "index_daily", P2), ("贏大盤天數比例", "beat_days", PCT), ("策略累計", "strat_cum", PCT), ("大盤累計", "index_cum", PCT),
                   ("大盤上漲天數比例", "index_up_days", PCT)], R["exposure_daily"], note="依前一日收盤時的實際水位（持股市值 / 淨值）分組，看當天策略與大盤的表現")
sheet("水位_交易", [("進場時實際水位", "bucket", None), ("交易數", "trades", N0), ("勝率", "win", PCT), ("平均報酬", "avg", PCT), ("中位數", "median", PCT),
                   ("超額中位數", "median_excess", PCT), ("贏大盤比例", "beat_index", PCT), ("平均持有天數", "days", N1)], R["exposure_trades"])
sheet("FZ14_交易", [("進場時 FZ14", "fz14_at_entry", None), ("交易數", "trades", N0), ("勝率", "win", PCT), ("平均報酬", "avg", PCT), ("中位數", "median", PCT),
                   ("贏大盤比例", "beat_index", PCT)], R["fz14_trades"], note="FZ14 越低代表市場越安全（水位越高）")
names = {"stop": "停損", "trend": "跌破均線（季線／10 日線）", "rank": "排名掉出前 30%", "water": "水位下修／清倉", "margin_call": "融資追繳"}
sheet("出場原因", [("出場原因", "reason", None), ("交易數", "trades", N0), ("勝率", "win", PCT), ("平均報酬", "avg", PCT), ("中位數", "median", PCT),
                  ("平均持有天數", "days", N1), ("離持有期間高點回吐", "giveback", PCT)], [dict(r, reason=names.get(r["reason"], r["reason"])) for r in R["exit_reasons"]])
sheet("交易明細", [("代號", "ticker", None), ("買進日", "buy", None), ("賣出日", "sell", None), ("持有天數", "days", N1), ("報酬", "ret", PCT),
                  ("同期大盤", "index", PCT), ("超額", "excess", PCT), ("期間最高漲幅", "peak", PCT), ("出場原因", "reason", None),
                  ("進場時水位", "L", PCT), ("進場時 FZ14", "fz", N1)], [dict(t, reason=names.get(t["reason"], t["reason"])) for t in R["trades"]], color_col="excess")
wb.save(sys.argv[2]); print("saved", sys.argv[2])
