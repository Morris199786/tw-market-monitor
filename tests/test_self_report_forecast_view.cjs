// Run with node --test tests/test_self_report_forecast_view.cjs
const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const vm = require("node:vm");

const src = fs.readFileSync(path.join(__dirname, "../assets/self_report_forecast.js"), "utf8");
const metrics = src.slice(src.indexOf("  function forecastPeriod("), src.indexOf("  async function render("));
const escape = src.slice(src.indexOf("  const esc ="), src.indexOf("  let active"));
const {forecastMetrics: render, forecastPeriod} = vm.runInNewContext(
  escape + metrics + "\n({forecastMetrics, forecastPeriod})"
);
const rows = html => Array.from(html.matchAll(/<tr>([\s\S]*?)<\/tr>/g),
  row => Array.from(row[1].matchAll(/<t[hd][^>]*>([^<]*)<\/t[hd]>/g), cell => cell[1]));
const backtest = {
  start: "2026-10-21", end: "2026-12-18",
  twse: {predictions: 179, actual: 93, hits: 78, settled_days: 40},
  tpex: {predictions: 85, actual: 93, hits: 71, settled_days: 40}
};

test("four columns keep market totals, precision and recall distinct", () => {
  const html = render({backtest});
  assert.deepEqual(rows(html), [
    ["指標", "上市", "上櫃", "合計"],
    ["推薦次數", "179", "85", "264"],
    ["實際公布", "93", "93", "186"],
    ["命中次數", "78", "71", "149"],
    ["命中率", "43.6%", "83.5%", "56.4%"],
    ["召回率", "83.9%", "76.3%", "80.1%"]
  ]);
  assert.doesNotMatch(html, /月份命中|正確預測月份/);
});

test("missing market, zero denominator and zero hits render differently", () => {
  const twse = {predictions: 0, actual: 5, hits: 0};
  const tpex = {predictions: 2, actual: 2, hits: 2};
  assert.deepEqual(rows(render({backtest:{twse}})).slice(-2), [
    ["命中率", "—", "—", "—"], ["召回率", "0.0%", "—", "—"]
  ]);
  assert.deepEqual(rows(render({backtest:{twse,tpex}})).slice(-2), [
    ["命中率", "—", "100.0%", "100.0%"], ["召回率", "0.0%", "100.0%", "28.6%"]
  ]);
});

test("only provisional warnings remain in front of the table", () => {
  const html = render({backtest, pending_dates:["2026-12-21"], missing_forecast_dates:["2026-12-01"],
    evaluation_policy:"<unsafe>", backtest_detail: {includes_provisional:true,
      daily:[{date:"2026-12-18", tpex:{missed_tickers:["6590","6925"]}}]}});
  assert.match(html, /含當日暫結[\s\S]+<table/);
  assert.match(html, /<\/table>[\s\S]*<details class="sr-misses">[\s\S]*漏判明細（37 次）[\s\S]*6590、6925/);
  assert.match(html, /<details class="sr-method">[\s\S]*40 個觀察窗[\s\S]*2026-12-01[\s\S]*2026-12-21/);
  assert.ok(html.includes("&lt;unsafe&gt;") && !html.includes("<unsafe>"));
});

test("the period follows the published range, including year transitions", () => {
  assert.equal(forecastPeriod(backtest.start,backtest.end), "2026/10/21 – 12/18");
  assert.equal(forecastPeriod(backtest.start,"2027-01-08"), "2026/10/21 – 2027/01/08");
  assert.equal(forecastPeriod(backtest.start,null), "待結算");
});
