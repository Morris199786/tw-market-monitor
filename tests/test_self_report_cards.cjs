// Run with node --test tests/test_self_report_cards.cjs. Only the self-report
// renderer is loaded, with a local stub for the page and the JSON downloader.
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

test("ordinary and search cards use the same month, prior month and quarter", async () => {
  const html = await render([report]);
  assert.equal(await render([report], "7714"), html);
  assert.match(html, /前月 EPS（2026-10）.*0\.83 元/);
  assert.match(html, /單季 EPS\s*（2026-Q3）/);
  for (const text of ["1.25 元", "+134.00%", "2.99 元", "+69.00%"]) assert.ok(html.includes(text));
});

test("pending or invalid fields do not expose stale values or broker comparison inputs", async () => {
  for (const change of [{eps_parse_status: "failed"}, {quarter_period: null},
      {quarter_period: "2026-Q4"}, {quarter_eps: null}, {quarter_eps: " "}]) {
    const html = await render([{...report, ...change}]);
    assert.match(html, /待確認/);
    assert.doesNotMatch(html, /2\.99|69\.00%|data-broker-kind="quarter"/);
  }
});

test("zero, negative and adjacent prior month across a year boundary", async () => {
  const row = {...report, monthly_period:"2026-01", monthly_eps:0, previous_month_period:"2025-12", previous_month_eps:-.01};
  assert.match(await render([row]), /0\.00 元[\s\S]*前月 EPS（2025-12）.*-0\.01 元/);
  assert.doesNotMatch(await render([{...row, previous_month_period:"2025-01"}]), /前月 EPS/);
});

test("EPS retains more than two decimals when the issuer reports them", async () => {
  const html = await render([{...report, monthly_eps: .002, previous_month_eps: -.055, quarter_eps: .0611}]);
  for (const text of ["0.002 元", "-0.055 元", "0.0611 元"]) assert.ok(html.includes(text));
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
  assert.match(html, /2\.99 元/);
  assert.doesNotMatch(html, /1\.77 元|4\.52 元/);
  assert.match(await render(data, "7714", "2026-10-21"), /4\.52 元/);
});
