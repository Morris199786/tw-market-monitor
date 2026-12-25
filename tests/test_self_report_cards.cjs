// Run with node tests/test_self_report_cards.cjs. Exercise the self-report and
// quarterly renderers with local stubs for the page and the JSON downloader.
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const vm = require("node:vm");
const test = require("node:test");
const code = fs.readFileSync(path.join(__dirname, "../assets/ui_v2.js"), "utf8");
const section = (start, end) => code.slice(code.indexOf(start), code.indexOf(end, code.indexOf(start)));
const report = {
  ticker: "7714", name: "創泓科技", match_reason: "attention_trading",
  publish_date: "2026-12-21", publish_time: "14:03:17", eps_parse_status: "parsed",
  monthly_period: "2026-11", monthly_eps: 1.25, monthly_eps_yoy: 134,
  previous_month_period: "2026-10", previous_month_eps: .83,
  quarter_period: "2026-Q3", quarter_eps: 2.99, quarter_eps_yoy: 69
};

async function render(items, query = "", selected = "") {
  const box = {firstElementChild: {querySelector: () => ({})}};
  const globals = {
    window: {__twSelfChosenDate: selected},
    document: {getElementById: () => ({dataset:{}})},
    $: id => id === "#selfReportCards" ? box : null,
    J: async p => {
      assert.equal(p, "./data/self_reports.json");
      return {items, updated_at:"2026-12-21"};
    },
    selfReportSearch: query, selfReportDate: selected, earningsStamp: () => {},
    epsNewsSourceNote: () => ""
  };
  vm.runInNewContext(section("function normalizeSelfReportDate(", "function featureIcon(") +
    section("function selfReportEscape(", "function earningsStamp(") +
    section("async function selfReports(", "function setupSelfReportSearch("), globals);
  await globals.selfReports();
  return box.innerHTML;
}

const bars = html => [...html.matchAll(/<div class="sr-bar[ "][\s\S]*?<\/b><\/div>\s*<div class="sr-bar-label">[\s\S]*?<\/div>/g)]
  .map(([bar]) => [bar.match(/sr-bar-label"><[^>]+>([^<]+)/)[1], bar.match(/<b [^>]*>([^<]+)/)[1]]);

test("ordinary and search cards use the same month, prior month and quarter", async () => {
  const html = await render([report]);
  assert.equal(await render([report], "7714"), html);
  assert.match(html, /1\.25<small> 元/);
  assert.match(html, /class="sr-tag rise"[^>]*>年增 134%/);
  assert.match(html, /Q3 EPS <b class="rise"[^>]*>年增 69%/);
  assert.deepEqual(bars(html), [["Q3整季","2.99"],["10月","0.83"],["11月","1.25"]]);
  assert.match(html, /title="單季 EPS（2026-Q3）"/);
  assert.match(html, /title="前月 EPS（2026-10）"/);
});

test("pending or invalid fields do not expose stale values or broker comparison inputs", async () => {
  for (const change of [{eps_parse_status: "failed"}, {quarter_period: null},
      {quarter_period: "2026-Q4"}, {quarter_eps: null}, {quarter_eps: " "}]) {
    const html = await render([{...report, ...change}]);
    assert.match(html, /待確認/);
    assert.doesNotMatch(html, /2\.99|69%|data-broker-kind="quarter"/);
  }
});

test("zero, negative and adjacent prior month across a year boundary", async () => {
  const row = {...report, monthly_period:"2026-01", monthly_eps:0, previous_month_period:"2025-12", previous_month_eps:-.01};
  const html = await render([row]);
  assert.match(html, /0\.00<small> 元[\s\S]*前月 EPS（2025-12）/);
  assert.deepEqual(bars(html).filter(b => b[0] !== "Q3整季"), [["12月","-0.01"],["1月","0.00"]]);
  assert.doesNotMatch(await render([{...row, previous_month_period:"2025-01"}]), /前月 EPS/);
});

test("EPS retains more than two decimals when the issuer reports them", async () => {
  const html = await render([{...report, monthly_eps: .002, previous_month_eps: -.055, quarter_eps: .0611}]);
  assert.match(html, /0\.002<small> 元/);
  assert.deepEqual(bars(html).map(b => b[1]), ["0.0611", "-0.055", "0.002"]);
});

test("search uses only attention notices and retains unresolved records", async () => {
  const data = [
    {...report, match_reason:"direct_self_report", name:"主動公告"},
    {...report, match_reason:"news_backup", name:"新聞備援"},
    {...report, name:"待查公司", eps_parse_status:"failed", monthly_period:null}
  ];
  for (const query of ["", "7714"]) {
    const html = await render(data, query);
    assert.doesNotMatch(html, /主動公告|新聞備援/);
    assert.match(html, /待查公司/);
  }
});

test("search respects explicit dates, otherwise retains latest quarter and same-day correction", async () => {
  const data = [
    {...report, publish_time:"14:00:00", quarter_eps:1.77},
    {...report, publish_date:"2026-10-21", monthly_period:"2026-09", monthly_eps:4.52},
    report
  ];
  const html = await render(data, "創泓");
  assert.ok(bars(html).some(b => b[1] === "2.99"));
  assert.doesNotMatch(html, /1\.77|4\.52/);
  assert.match(await render(data, "7714", "2026-10-21"), /4\.52<small> 元/);
});

const source = "https://mopsov.twse.com.tw/mops/web/ajax_t05sr01_1?COMPANY_ID=7714&SPOKE_DATE=";

test("sources belong to the disclosure and an adjacent, verified prior month", async () => {
  const row = {...report, source_url:source+"20261221", previous_month_source_url:source+"20261211"};
  const html = await render([row]);
  assert.match(html, /&amp;SPOKE_DATE=20261221"[^>]+本次公告/);
  assert.match(html, /&amp;SPOKE_DATE=20261211"[^>]+前月公告/);
  assert.doesNotMatch(await render([{...row, previous_month_period:"2025-11"}]), /前月公告/);
  assert.doesNotMatch(await render([{...row, source_url:"https:\/\/mops.twse.com.tw.example.org/"}]), /本次公告/);
});

test("an invalid publication date cannot validate EPS for broker comparisons", async () => {
  for (const publish_date of ["2026-12-32", "2027-02-29", "unknown"]) {
    const html = await render([{...report, publish_date}]);
    assert.doesNotMatch(html, /data-broker-kind|1\.25<small>|2\.99<small>|0\.83<small>/);
  }
});

test("compact row keeps full filing identity, omits empty prior column and preserves broker targets", async () => {
  const row = {...report, previous_month_eps:null, monthly_eps_yoy:-12.37};
  const html = await render([row], "", report.publish_date);
  assert.deepEqual(bars(html).map(b => b[0]), ["Q3整季", "11月"]);
  assert.doesNotMatch(html, /前月|10月 EPS/);
  assert.match(html, /data-stock-nav-code="7714"/);
  assert.match(html, /<span hidden>2026-12-21 <\/span>14:03/);
  assert.match(html, /class="sr-tag fall" title="公告年增 -12.37%">年減 12%/);
  assert.match(html, /data-broker-kind="monthly" data-broker-period="2026-11" data-broker-value="1.25"/);
  assert.match(html, /data-broker-kind="quarter" data-broker-period="2026-Q3" data-broker-value="2.99"/);
  assert.equal(bars(await render([report])).length, 3);
});

test("turning points need the published prior-year EPS; a bare percentage stays as published", async () => {
  const tag = async change => (await render([{...report, ...change}])).match(/class="sr-tag[^>]*>([^<]+)/)[1];
  assert.equal(await tag({monthly_eps:-.03, monthly_eps_prior:.05, monthly_eps_yoy:-160}), "盈轉虧");
  assert.equal(await tag({monthly_eps:.03, monthly_eps_prior:-.05, monthly_eps_yoy:160}), "虧轉盈");
  assert.equal(await tag({monthly_eps:-.3, monthly_eps_prior:-.1, monthly_eps_yoy:-200}), "虧損擴大");
  assert.equal(await tag({monthly_eps:-.1, monthly_eps_prior:-.3, monthly_eps_yoy:67}), "虧損縮小");
  assert.equal(await tag({monthly_eps:-.03, monthly_eps_yoy:-160}), "年增 -160%");
  assert.equal(await tag({monthly_eps_yoy:null, monthly_eps_yoy_text:"由虧轉盈"}), "由虧轉盈");
  assert.equal(await tag({monthly_eps_yoy:7.57}), "年增 7.6%");
});

test("prior-year EPS and revenue appear only when the notice provides them", async () => {
  const html = await render([{...report, monthly_eps_prior:.53, monthly_revenue_yoy:-21.78}]);
  assert.deepEqual(bars(html).map(b => b[0]), ["Q3整季", "去年11月", "10月", "11月"]);
  assert.match(html, /11月營收 <b class="fall">年減 22%/);
  assert.doesNotMatch(await render([report]), /去年|營收/);
  const alone = await render([{...report, quarter_eps:null, previous_month_eps:null}]);
  assert.equal(bars(alone).length, 0);
});

test("months and quarters outside the filing year show an explicit year", async () => {
  const html = await render([{...report,publish_date:"2027-01-05"}]);
  assert.match(html, /2026\/11月 EPS/);
  assert.match(html, /2026\/Q3 EPS/);
  assert.match(html, /<span>2027-01-05 <\/span>/);
});

const tracker = fs.readFileSync(path.join(__dirname, "../assets/earnings_tracker.js"), "utf8");
const quarterly = {metricOrder:["eps", "gross_margin", "operating_margin"], esc:String};
vm.runInNewContext(
  tracker.slice(tracker.indexOf("function withAdjacentQuarter("), tracker.indexOf("async function load(")) +
  tracker.slice(tracker.indexOf("function earningsNumber("), tracker.indexOf("function reportItem(")), quarterly);
const comparison = row => quarterly.earningsComparison(quarterly.withAdjacentQuarter(row));

test("quarterly card differentiates direct single-quarter EPS from estimates", () => {
  const row = {period:"2026-Q3", prev_period:"2026-Q2", eps:2.99, prev_eps:2.4,
    eps_basis:"attention_single_quarter", eps_source_url:source+"20261221", prev_eps_basis:"cumulative_difference"};
  const html = comparison(row);
  assert.match(html, /2\.99<small> 元/);
  assert.match(html, /2026-Q3 EPS <a href="https:\/\/mopsov\.twse\.com\.tw\/[^>]+>注意交易公告/);
  assert.match(html, /2026-Q2 EPS 以同年度累計 EPS 差額估算/);
  assert.doesNotMatch(comparison({...row, eps_source_url:"javascript:alert(0)"}), /href=/);
});

test("only the immediately preceding quarter contributes values, labels and changes", () => {
  const row = {period:"2027-Q1", prev_period:"2026-Q4", eps:0.002, prev_eps:-0.055,
    prev_eps_basis:"attention_single_quarter", prev_eps_source_url:source+"20261221"};
  const html = comparison(row);
  assert.match(html, /0\.002<small> 元/);
  assert.match(html, /-0\.055<small> 元/);
  assert.match(html, /\+0\.057<\/span>/);
  assert.match(html, /2026-Q4 EPS <a/);
  for (const prev_period of ["2026-Q1", "2027-Q4", "", null]) {
    const invalid = comparison({...row, prev_period});
    assert.doesNotMatch(invalid, /0\.055|0\.057|注意交易公告|轉虧為盈/);
    assert.match(invalid, /待補/);
  }
});
