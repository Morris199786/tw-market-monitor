import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {runInNewContext} from 'node:vm';

const ui=readFileSync(new URL('../assets/research_merged.js',import.meta.url),'utf8');
const registry={
  6285:{name:'啟碁',aliases:['WNC','啟碁科技股份有限公司']},
  2645:{name:'長榮航太'},2618:{name:'長榮航'},2603:{name:'長榮'},
  6274:{name:'台燿',aliases:['TUC']},2382:{name:'廣達'},
  2027:{name:'大成鋼'},5287:{name:'數字'},3081:{name:'聯亞'},3105:{name:'穩懋'}
};
// Run the actual search predicates without a network or browser.
const search=runInNewContext(`
  let query='',category='全部',selectedDay='',rows=[],recordingsOnly=false;
  const clean=x=>String(x??'').trim();
  ${ui.slice(ui.indexOf('const marketOf ='),ui.indexOf('function heading('))}
  ${ui.slice(ui.indexOf('const normalizeSearch ='),ui.indexOf('function appendCoverage('))}
  buildCompanyAliases(registry);
  (q,row,tab='全部',recordings=false,day='')=>{
    query=q;category=tab;recordingsOnly=recordings;selectedDay=day;
    return matching(row);
  }
`,{registry});
const broker=b=>({source_kind:'broker',ticker:b.ticker,_liveBroker:b});
const business=ai=>({source_kind:'business',_business:{ai}});
const sector=data=>broker({report_type:'sector',...data});

test('Meeting recordings filter uses the source and respects market, date and search',()=>{
  const tab='法說／訪談';
  const memo={category:tab,source:'業務提供會議錄音',ticker:'1597.TW',date:'2026-12-17',original_type:'call memo'};
  const other={...memo,source:'凱基',story:'業務提供會議錄音'};
  assert.equal(search('',other,tab),true);
  assert.equal(search('',other,tab,true),false);
  assert.equal(search('',{...memo,market:'US'},tab,true),false);
  assert.equal(search('',{...memo,category:'市場情報'},tab,true),false);
  assert.equal(search('',{...memo,original_type:'法說會'},tab,true),true);
  assert.equal(search('1597',memo,tab,true,memo.date),true);
  assert.equal(search('1597',memo,tab,true,'2026-12-16'),false);
  assert.equal(search('6285',memo,tab,true),false);
});

test('Other issuers stay excluded even with the same number, issuer or peer in body',()=>{
  const other={report_type:'company',name:'長榮航太',ticker:'2645',summary:['供應商啟碁 6285 TT'],
    stock_views:[{ticker:'6285'}],financial_forecasts:[{value:16285}]};
  for(const r of [business(other),broker(other),{ticker:'2645.TW',story:'啟碁 6285'}]){
    for(const q of ['6285','啟碁','WNC','長榮','長榮航'])assert.equal(search(q,r),false,q);
    assert.equal(search('2645',r),true);
  }
  assert.equal(search('2382',{ticker:'2382.HK',company:'舜宇光學科技'}),false);
});
test('Exact numeric values, years and ordinary words cannot identify stocks',()=>{
  const r=sector({summary:['營收為 6285，目標價 6285 元，2027 年數字，另有 16285 和 6.6285。']});
  for(const term of ['6285','啟碁','2027','5287'])assert.equal(search(term,r),false);
  assert.equal(search('6285',business({report_type:'theme',visualizations:[{rows:[[16285,6285]]}]})),false);
  assert.equal(search('長榮航',sector({summary:'長榮航太新增訂單'})),false);
  assert.equal(search('6274',sector({summary:'UMC'})),false);
  assert.equal(search('6274',sector({summary:'TUC'})),true);
});
test('Aliases find same issuer including named sections, shared tables and confirmed source coverage',()=>{
  const cases=[broker({report_type:'company',ticker:'6285'}),business({report_type:'sector',summary:['啟碁訂單']}),
    sector({financial_forecasts:[{scope:'啟碁',evidence:'啟碁 6285 TT'}]}),
    sector({covered_tickers:['6285']}),sector({stock_views:[{ticker:'6285'}]}),
    {ticker:'2330.TW;2454.TW',story:'WNC 出貨增加',is_multi_company:true},
    {company:'論壇(產業主題場)',ticker:'2330.TW',story:'6285.TW 物料需求增加'}];
  for(const r of cases)for(const q of ['6285','６２８５','6285.TW','啟碁','啟碁科技股份有限公司','WNC'])
    assert.equal(search(q,r),true,q);
  const pair={source_kind:'business',ticker:'3081、3105',company:'聯亞、穩懋',_business:{}};
  assert.ok(search('聯亞',pair)&&search('3105',pair)&&!search('6285',pair));
});
test('Industry filter and normal keyword search remain usable',()=>{
  const r=business({report_type:'sector',summary:['啟碁 低軌衛星']});
  assert.equal(search('6285 低軌衛星',r,'產業報告'),true);
  assert.equal(search('6285 伺服器',r),false);
  assert.equal(search('低軌衛星',r,'券商報告'),true);
  assert.equal(search('6285',business({report_type:'company',ticker:'6285'}),'產業報告'),false);
});

const dates=readFileSync(new URL('../assets/report_dates.js',import.meta.url),'utf8');
const order=runInNewContext(`
  ${dates}
  const clean=x=>String(x??'').trim();
  ${ui.slice(ui.indexOf('const broker ='),ui.indexOf('function inCategory('))}
  ${ui.slice(ui.indexOf('function brokerDay('),ui.indexOf('function dateLabel('))}
  let category;
  (tab,rows)=>{
    category=tab;
    return rows.map(r=>r.source_kind==='broker'
      ? {...r,original_date:r.date,date:ReportDates.group(r)} : r)
      .sort(compareReportDate).sort(compareWithinDay);
  }
`);

test('Weekend industry research stays in Monday’s group below the newer 其陽 memo',()=>{
  const older={id:'sector',source_kind:'broker',report_type:'sector',date:'2026-12-19',ai_processed:true};
  const memo={id:'3564',source_kind:'line',category:'法說／訪談',date:'2026-12-21'};
  const sameDay={...older,id:'monday',date:memo.date};
  const result=order('全部',[older,memo,sameDay]);
  assert.ok(result.every(r=>r.date===memo.date));
  assert.deepEqual(result.map(r=>r.id),['monday','3564','sector']);
});

test('T+1 and PDF reports use their report dates, then existing tie breakers',()=>{
  const friday={id:'friday',source_kind:'broker',broker:'UBS',date:'2026-12-18'};
  const pdf={id:'pdf',source_kind:'business',date:'2026-12-21',_business:{ai:{date:'2026-12-21'}}};
  const late={...pdf,id:'late',_business:{ai:{date:'2026-12-17'}}};
  const pending={...pdf,id:'pending',_business:{}};
  const recent={...friday,id:'recent',ai_processed_at:'2026-12-22T00:00:00Z'};
  for(const tab of ['券商報告','產業報告']){
    const result=order(tab,[pending,friday,late,pdf,recent]);
    assert.ok(result.every(r=>r.date===pdf.date));
    assert.deepEqual(result.map(r=>r.id),['pdf','recent','friday','late','pending']);
  }
});
