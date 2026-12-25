/* 產業資料庫：券商報告／法說訪談／市場情報／美股；不呼叫 AI API。 */
(() => {
'use strict';
const root = document.getElementById('reports');
const legacy = document.getElementById('reportList');
if (!root || !legacy) return;
const esc = x => String(x ?? '').replace(/[&<>"']/g, c => ({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
const clean = x => {
  if (Array.isArray(x)) return x.map(clean).filter(Boolean).join('\n');
  const v = String(x ?? '').trim();
  return /^(?:null|none|nan)$/i.test(v) ? '' : v;
};
const categories = ['全部','券商報告','產業報告','法說／訪談','美股'];
let category = '全部', query = '', rows = [], manifest = null;
let recordingsOnly = false;
let selectedDay = '', calendarMonth = '', searchSeq = 0, searchHits = null;
let indexRows = []; 
let limit = 30, loaded = false, loading = false, searchTimer, readerSerial = 0, scrollY = 0;
const cache = new Map();
const panel = document.createElement('section');
panel.id = 'researchMergedPanel';
panel.innerHTML = `<div class="rm-toolbar"><div class="rm-cats">${categories.map(c => `<button type="button" class="rm-chip" data-category="${esc(c)}">${esc(c)}</button>`).join('')}</div><div class="rm-date-tools"><button id="rmDateToggle" type="button">📅 <span id="rmDateLabel">全部日期</span></button><button id="rmLatest" type="button">最新報告</button><button id="rmRecordings" type="button" aria-pressed="false" hidden>業務錄音</button></div><div class="rm-search"><input id="rmQuery" type="search" placeholder="搜尋公司、代號、主題或內文" aria-label="搜尋研究報告"><button id="rmClear" type="button" aria-label="清除搜尋" title="清除搜尋">×</button></div><div class="rm-meta" id="rmMeta">載入研究索引中…</div><div id="rmCalendar" hidden></div></div><div id="rmCards"></div><button id="rmMore" type="button" hidden>顯示更多</button>`;
legacy.parentNode.insertBefore(panel, legacy);
const reader = document.createElement('div');
reader.id = 'rmReader'; reader.hidden = true;
reader.innerHTML = `<div class="rm-reader-header" role="banner"><strong id="rmReaderTitle"></strong><button type="button" id="rmClose" aria-label="關閉">✕</button></div><main id="rmReaderContent"></main>`;
document.body.appendChild(reader);
const style = document.createElement('style');
style.textContent = `
#researchMergedPanel[hidden],#researchMergedPanel [hidden],#rmReader[hidden]{display:none!important}
#researchMergedPanel{font:14px/1.65 -apple-system,BlinkMacSystemFont,'Noto Sans TC',sans-serif;color:#243246;margin:12px 0 24px}
#researchMergedPanel * ,#rmReader *{box-sizing:border-box}
#researchMergedPanel .rm-toolbar{display:grid;gap:10px;margin-bottom:14px}
#researchMergedPanel .rm-cats{display:flex;flex-wrap:nowrap;align-items:center;gap:8px;padding:2px 0 6px;overflow-x:auto;overflow-y:hidden;-webkit-overflow-scrolling:touch;scrollbar-width:none;scroll-snap-type:x proximity}
#researchMergedPanel .rm-cats::-webkit-scrollbar{display:none}
#researchMergedPanel button,#researchMergedPanel input{font:inherit}
#researchMergedPanel .rm-chip{flex:0 0 auto;white-space:nowrap;min-height:40px;border:1px solid #dce1e8;background:#fff;color:#808895;border-radius:999px;padding:7px 14px;font-size:14px;font-weight:750;text-align:center;scroll-snap-align:nearest}
#researchMergedPanel .rm-chip.active{background:#141924;border-color:#141924;color:#fff}
#researchMergedPanel .rm-search{display:flex;gap:8px}
#researchMergedPanel #rmQuery{min-width:0;flex:1;background:#fff;color:#243246;border:1px solid #d4dce7;border-radius:10px;padding:10px 12px;font-size:14px}
#researchMergedPanel #rmClear,#researchMergedPanel #rmMore{border:1px solid #d4dce7;background:#fff;color:#243246;border-radius:10px;padding:10px 13px}
#researchMergedPanel .rm-meta{font-size:12px;color:#64748b}
#researchMergedPanel .rm-date{font-weight:700;margin:20px 0 8px;font-size:14px}
#researchMergedPanel .rm-card{border:1px solid #dce3eb;background:#fff;border-radius:15px;padding:14px;margin:10px 0;overflow-wrap:anywhere;min-width:0}
#researchMergedPanel .rm-title{font-size:17px;font-weight:750;line-height:1.45}
#researchMergedPanel .rm-sub{color:#64748b;font-size:12px;margin:5px 0 10px}
#researchMergedPanel .rm-story{white-space:pre-line;font-size:14px;line-height:1.7;display:block;overflow:visible}
#researchMergedPanel .rm-company-list{margin:8px 0 12px;color:#64748b;font-size:13px}
#researchMergedPanel .rm-company-list>div{padding:3px 0}
#researchMergedPanel .rm-open{margin-top:10px;border:0;border-radius:8px;background:#eaf1ff;color:#2058bb;padding:8px 12px;font-weight:650}
#researchMergedPanel #rmMore{width:100%;margin-top:12px}
#rmReader{position:fixed;inset:0;z-index:2147483000;background:#f7f9fc;color:#243246;overflow:auto;width:100%;font:15px/1.8 -apple-system,BlinkMacSystemFont,'Noto Sans TC',sans-serif;overscroll-behavior:contain}
#rmReader .rm-reader-header{position:sticky;top:0;z-index:2;display:flex;align-items:center;justify-content:space-between;gap:12px;background:#fff;border-bottom:1px solid #e1e6ee;padding:calc(12px + env(safe-area-inset-top)) 16px 12px}
#rmReaderTitle{flex:1;min-width:0;font-size:17px;line-height:1.35;overflow-wrap:anywhere}
#rmClose{flex:0 0 42px;border:1px solid #dce3eb;background:#fff;color:#233247;border-radius:50%;width:38px;height:38px;font-size:21px}
#rmReaderContent{max-width:900px;width:100%;margin:auto;padding:18px 15px calc(28px + env(safe-area-inset-bottom))}
#rmReader .rm-info{color:#64748b;font-size:13px;margin-bottom:10px}
#rmReader .rm-section{background:#fff;border:1px solid #e3e8f0;border-radius:13px;padding:15px;margin:12px 0;overflow-wrap:anywhere}
#rmReader h3{font-size:16px;margin:0 0 10px;color:#1d3554}
#rmReader .rm-table-scroll{overflow-x:auto;max-width:100%}
#rmReader table{border-collapse:collapse;width:100%;font-size:13px}
#rmReader th,#rmReader td{padding:10px;border-bottom:1px solid #e1e6ee;text-align:left;vertical-align:top;min-width:95px}
#rmReader .rm-number{font-variant-numeric:tabular-nums;white-space:nowrap;text-align:right}
#rmReader td details{min-width:100px;max-width:260px}
#rmReader .rm-original-text{white-space:pre-wrap;overflow-wrap:anywhere;font-size:14px;line-height:1.8}
#rmReader .rm-table-wrap{max-width:100%;overflow-x:auto;-webkit-overflow-scrolling:touch}
#rmReader table{border-collapse:collapse;width:100%;font-size:14px}
#rmReader th,#rmReader td{border-bottom:1px solid #e6ebf2;text-align:left;padding:9px 10px;vertical-align:top}
#rmReader th{background:#f3f6fa;font-weight:650}
#researchAiAudit,#reportList .report-v2-tabs{display:none!important}
#researchMergedPanel .rm-date-group{margin:0 0 10px;border:1px solid #dce3eb;border-radius:17px;background:#f8fafc;overflow:hidden}
#researchMergedPanel .rm-date-group>.report-date-head{min-height:64px;display:flex;align-items:center;justify-content:space-between;padding:12px 16px;cursor:pointer;list-style:none}
#researchMergedPanel .rm-date-group>.report-date-head::-webkit-details-marker{display:none}
#researchMergedPanel .rm-date-group>.report-date-head b{font-size:17px}
#researchMergedPanel .rm-date-group>.report-date-head small{font-size:12px;color:#8a94a3;margin-left:8px}
#researchMergedPanel .rm-date-group>.report-date-body{padding:0 12px 12px}
#researchMergedPanel .rm-date-group[open] .report-date-arrow{transform:rotate(180deg)}
#researchMergedPanel .rm-date-tools{display:flex;gap:9px}
#researchMergedPanel .rm-date-tools button{border:1px solid #d4dce7;border-radius:12px;background:#fff;color:#263344;padding:9px 12px}
#rmCalendar{max-width:440px;border:1px solid #dce3eb;border-radius:18px;padding:15px;background:#fff;box-shadow:0 12px 35px #11182724}
#rmCalendar .rm-cal-head,#rmCalendar .rm-cal-foot{display:flex;justify-content:space-between;align-items:center;gap:8px;margin:8px 0 14px}
#rmCalendar button{background:transparent;color:#1d293b;border:0;border-radius:10px;min-height:39px;font:inherit}
#rmCalendar .rm-cal-grid{display:grid;grid-template-columns:repeat(7,1fr);gap:3px;text-align:center}
#rmCalendar .rm-cal-grid>b{padding:8px 0;color:#7a8494}
#rmCalendar .rm-cal-grid>button{position:relative;min-height:45px}
#rmCalendar .rm-cal-grid>button.selected{background:#151b27;color:#fff}
#rmCalendar .rm-cal-grid i{position:absolute;bottom:3px;left:calc(50% - 3px);width:6px;height:6px;border-radius:50%;background:#26b879}
#rmCalendar .rm-cal-foot button{border:1px solid #dce3eb;padding:6px 12px}
#rmCalendar .rm-cal-foot button:last-child{background:#151b27;color:#fff}
#researchMergedPanel mark.rm-hit,#rmReader mark.rm-hit{background:#ffe17b;color:#243246;border-radius:2px;padding:0 1px}
#researchMergedPanel .rm-type{font-weight:750;color:#2563c9}
#researchMergedPanel .rm-empty{padding:20px;text-align:center;color:#64748b}
html[data-theme=dark] #researchMergedPanel .rm-chip,html[data-theme=dark] #rmCalendar,html[data-theme=dark] #researchMergedPanel .rm-date-group{background:#22272e;color:#e5e8ec;border-color:#414a55}
html[data-theme=dark] #researchMergedPanel .rm-chip.active{background:#10151e;color:#fff}
html[data-theme=dark] #researchMergedPanel .rm-card{background:#22272e;color:#e5e8ec;border-color:#414a55}
body.rm-reader-open{overflow:hidden}
@media(max-width:600px){#rmReaderContent{padding:12px 12px 30px}#rmReader .rm-section{padding:12px}}

#rmReader .rm-ai-chart{margin:18px 0;padding:16px;border:1px solid #dfe6ef;border-radius:14px;background:#fbfcfe;max-width:100%;overflow:hidden}
#rmReader .rm-ai-chart figcaption{font-size:16px;font-weight:750;margin-bottom:12px}
#rmReader .rm-ai-bars{display:grid;gap:12px}
#rmReader .rm-ai-barrow{display:grid;grid-template-columns:minmax(90px,1fr) minmax(70px,2fr) auto;gap:9px;align-items:center;font-size:13px}
#rmReader .rm-ai-track{height:13px;border-radius:7px;background:#e9eef4;overflow:hidden}
#rmReader .rm-ai-track i{display:block;height:100%;border-radius:7px}
#rmReader .rm-ai-line{display:block;width:100%;max-height:220px}
#rmReader .rm-ai-donut{height:180px;width:180px;max-width:100%;border-radius:50%;margin:0 auto 14px;mask:radial-gradient(circle,transparent 0 45%,#000 46%);-webkit-mask:radial-gradient(circle,transparent 0 45%,#000 46%)}
#rmReader .rm-ai-legend{display:flex;gap:9px 16px;flex-wrap:wrap;font-size:12px;margin-top:12px}
#rmReader .rm-ai-legend span{display:inline-flex;gap:5px;align-items:center}
#rmReader .rm-ai-legend i{width:9px;height:9px;display:inline-block;border-radius:2px}
#rmReader .rm-ai-chart small{display:block;color:#64748b;margin-top:10px}
`;
style.textContent += `
#rmReader .rm-ai-heading{font-size:16px;margin:18px 0 8px}
#rmReader .rm-ai-paragraph{margin:10px 0;line-height:1.85;white-space:pre-wrap}
#rmReader .rm-ai-list{padding-left:22px;margin:10px 0}
#rmReader .rm-ai-list li{margin:6px 0}
#rmReader .rm-ai-quote{border-left:3px solid #94a3b8;padding:6px 14px;margin:12px 0;background:#f8fafc;white-space:pre-wrap}
 /* AI 全文閱讀：只改善排版，不更動 AI 產出的內容 */
 #rmReader .rm-ai-paragraph{font-size:16px;line-height:1.72;margin:10px 0 15px;overflow-wrap:break-word}
 #rmReader .rm-ai-heading{font-size:17px;line-height:1.5;margin:23px 0 10px}
 #rmReader .rm-ai-list{font-size:16px;line-height:1.72}
 #rmReader .rm-ai-table{margin:16px 0 20px;min-width:0;max-width:100%}
 #rmReader .rm-ai-table-title{font-size:15px;font-weight:750;color:#1d3554;margin:0 0 9px;line-height:1.5}
 #rmReader .rm-ai-table-hint{font-size:12px;color:#64748b;margin:0 0 7px}
 #rmReader .rm-ai-table .rm-table-scroll{display:block;max-width:100%;overflow-x:auto;overflow-y:hidden;-webkit-overflow-scrolling:touch;overscroll-behavior-x:contain;border:1px solid #e3e8f0;border-radius:9px}
 #rmReader .rm-ai-table table{width:100%;min-width:560px;table-layout:auto;border-collapse:collapse;font-size:14px;line-height:1.55}
 #rmReader .rm-ai-table[data-cols="4"] table{min-width:760px}
 #rmReader .rm-ai-table[data-cols="5"] table{min-width:900px}
 #rmReader .rm-ai-table th,#rmReader .rm-ai-table td{min-width:130px;padding:11px 13px;overflow-wrap:break-word;word-break:normal;vertical-align:top}
 #rmReader .rm-ai-table th{white-space:nowrap;background:#f3f6fa;font-weight:700}
 #rmReader .rm-ai-table-note{display:block;font-size:12px;line-height:1.6;color:#64748b;margin-top:8px}
 @media(max-width:600px){
   #rmReader .rm-ai-paragraph{font-size:16px;line-height:1.7;margin:9px 0 13px}
   #rmReader .rm-ai-heading{font-size:17px;margin:20px 0 8px}
   #rmReader .rm-ai-list{font-size:16px;line-height:1.7}
   #rmReader .rm-ai-table table{font-size:13.5px;min-width:580px}
   #rmReader .rm-ai-table[data-cols="4"] table{min-width:780px}
   #rmReader .rm-ai-table[data-cols="5"] table{min-width:940px}
   #rmReader .rm-ai-table th,#rmReader .rm-ai-table td{padding:10px 12px;min-width:135px}
 }
`;

/* 2026-10-27: 全資料庫一致字級；閱讀全文標題列隔離網站全域樣式 */
style.textContent += `
#researchMergedPanel .rm-title{font-size:18px!important;line-height:1.45!important}
#researchMergedPanel .rm-story{font-size:15px!important;line-height:1.65!important;white-space:pre-line!important;margin:7px 0 10px!important}
#researchMergedPanel .rm-sub,#researchMergedPanel .report-meta{font-size:13px!important;line-height:1.5!important}
#researchMergedPanel .rm-card{padding:13px!important}
#researchMergedPanel .rm-card .report-title{font-size:18px!important;line-height:1.45!important}
#researchMergedPanel .rm-card .report-summary,#researchMergedPanel .rm-card .report-details-body{font-size:15px!important;line-height:1.65!important}
#researchMergedPanel .rm-card .report-summary li{margin-bottom:5px!important}
#rmReader{font-size:16px!important;line-height:1.65!important}
#rmReader > .rm-reader-header{position:sticky!important;top:0!important;z-index:10!important;display:flex!important;flex-direction:row!important;align-items:center!important;justify-content:space-between!important;gap:12px!important;width:100%!important;min-height:62px!important;height:auto!important;margin:0!important;padding:calc(9px + env(safe-area-inset-top)) 16px 10px!important;background:#fff!important;color:#243246!important;border-bottom:1px solid #e1e6ee!important}
#rmReaderTitle{display:block!important;flex:1 1 auto!important;min-width:0!important;font-size:18px!important;line-height:1.45!important;font-weight:750!important;white-space:normal!important;overflow-wrap:anywhere!important;color:#243246!important}
#rmReader > .rm-reader-header #rmClose{display:flex!important;align-items:center!important;justify-content:center!important;flex:0 0 40px!important;margin:0!important}
#rmReader .rm-info{font-size:13px!important;line-height:1.5!important}
#rmReader .rm-ai-paragraph,#rmReader .rm-ai-list,#rmReader .rm-ai-quote,#rmReader .rm-original-text{font-size:16px!important;line-height:1.65!important}
#rmReader .rm-ai-paragraph{margin:8px 0 12px!important}
#rmReader .rm-ai-list{margin:8px 0 12px!important}
#rmReader .rm-ai-heading{margin:17px 0 8px!important}
#rmReader .rm-section{margin:10px 0!important}
@media(max-width:600px){#rmReaderTitle{font-size:18px!important}#rmReader .rm-section{padding:12px!important}}
`;
/* AI 表格文字縮放保護：不覆寫既有桌機 14px／手機 13.5px 字級及排版。 */
style.textContent += `
#rmReader .rm-ai-table table,
#rmReader .rm-ai-table th,
#rmReader .rm-ai-table td {
  -webkit-text-size-adjust: 100%;
  text-size-adjust: 100%;
}
/* 只統一 AI 表格儲存格文字；不改 table、欄寬、間距、換行或滑動。 */
#rmReader .rm-ai-table th,
#rmReader .rm-ai-table td {
  font-size: 14px !important;
}
@media (max-width:600px) {
  #rmReader .rm-ai-table th,
  #rmReader .rm-ai-table td {
    font-size: 13.5px !important;
  }
}
`;
/* 全資料庫共用手機版視覺規格：僅調整展示，不更動資料、搜尋或 AI。 */
style.textContent += `
#researchMergedPanel{font-size:14px;line-height:1.65}
#researchMergedPanel .rm-toolbar{gap:12px;margin-bottom:16px}
#researchMergedPanel .rm-cats{gap:8px;padding:2px 0 4px}
#researchMergedPanel .rm-chip{font-family:inherit!important;font-size:14px!important;font-weight:650!important;min-height:40px;line-height:1.35;padding:9px 14px}
#researchMergedPanel .rm-date-tools{display:flex;align-items:center;gap:9px;flex-wrap:wrap}
#researchMergedPanel .rm-date-tools button{font-family:inherit!important;font-size:14px!important;font-weight:600!important;line-height:1.35!important;min-height:42px;padding:9px 13px!important;white-space:nowrap;border-radius:12px!important}
#researchMergedPanel .rm-search{display:flex;align-items:stretch;gap:8px;min-width:0}
#researchMergedPanel #rmQuery{min-width:0;min-height:44px;font-size:14px!important;font-weight:400!important;line-height:1.4!important;border-radius:12px!important;padding:10px 12px!important}
#researchMergedPanel #rmClear{min-height:44px;flex:0 0 auto;font-size:14px!important;font-weight:600!important;line-height:1.4!important;border-radius:12px!important;padding:9px 13px!important}
#researchMergedPanel .rm-meta{font-size:12px!important;line-height:1.5!important;margin:0;color:#718096}
#researchMergedPanel .rm-date-group>.report-date-head{min-height:58px;padding:12px 14px}
#researchMergedPanel .rm-date-group>.report-date-head b{font-size:16px!important;font-weight:700!important}
#researchMergedPanel .rm-date-group>.report-date-head small{font-size:12px!important;font-weight:500!important}
#researchMergedPanel .rm-card{padding:14px!important;margin:10px 0;border-radius:15px}
#researchMergedPanel .rm-title,#researchMergedPanel .rm-card .report-title{font-size:16px!important;line-height:1.5!important;font-weight:700!important;letter-spacing:0!important}
#researchMergedPanel .rm-card .report-broker{font-size:12px!important;line-height:1.5!important;font-weight:600!important;color:#778293}
#researchMergedPanel .rm-sub,#researchMergedPanel .report-meta{font-size:12px!important;line-height:1.55!important}
#researchMergedPanel .rm-story,#researchMergedPanel .rm-card .report-summary,#researchMergedPanel .rm-card .report-details-body{font-size:15px!important;line-height:1.72!important}
#researchMergedPanel .rm-story{white-space:pre-line!important;margin:9px 0 11px!important}
#researchMergedPanel .rm-card .report-summary{padding-left:22px;margin:10px 0}
#researchMergedPanel .rm-card .report-summary li{margin-bottom:8px!important}
#researchMergedPanel .report-meta{display:flex;flex-wrap:wrap;align-items:center;gap:6px;margin:8px 0 10px}
#researchMergedPanel .report-chip{font-size:12px!important;line-height:1.45!important;font-weight:600!important;max-width:100%;overflow-wrap:anywhere;white-space:normal}
#researchMergedPanel .report-target{max-width:100%;overflow-wrap:anywhere;white-space:normal}
/* 原券商報告仍使用既有完整卡片，縮小過大的標題與券商名稱。 */
#reportList .report-v2-card .report-broker,#reportCardsV3 .report-broker{font-size:12px!important;font-weight:600!important;line-height:1.5!important}
#reportList .report-v2-card .report-title,#reportCardsV3 .report-title{font-size:16px!important;font-weight:700!important;line-height:1.5!important;letter-spacing:0!important}
#reportList .report-v2-card .report-target,#reportCardsV3 .report-target{max-width:100%;white-space:normal!important;overflow-wrap:anywhere;line-height:1.45!important}
#reportList .report-v2-card .report-chip,#reportCardsV3 .report-chip{font-size:12px!important;line-height:1.45!important}
@media(max-width:600px){
 #researchMergedPanel .rm-card{padding:13px!important}
 #researchMergedPanel .rm-date-group>.report-date-body{padding:0 10px 10px}
 #researchMergedPanel .rm-date-tools button{font-size:14px!important}
}
`;
style.textContent += `
#rmReader .brv-root{display:grid;gap:14px;margin:16px 0}
#rmReader .brv-card{min-width:0;padding:14px;border:1px solid #dce3eb;border-radius:12px;background:#fff;color:#243246}
#rmReader .brv-card h4{font-size:15px;margin:0 0 12px}
#rmReader .brv-scroll{overflow-x:auto;max-width:100%;-webkit-overflow-scrolling:touch}
#rmReader .brv-table{border-collapse:collapse;min-width:380px;width:100%;font-size:13px}
#rmReader .brv-table th,#rmReader .brv-table td{padding:9px;border-bottom:1px solid #e3e8f0;white-space:nowrap}
#rmReader .brv-kpis{display:grid;grid-template-columns:repeat(auto-fit,minmax(125px,1fr));gap:10px}
#rmReader .brv-kpi{display:grid;gap:5px;padding:12px;border-radius:9px;background:#f2f5f8}
#rmReader .brv-legend{display:flex;gap:12px;flex-wrap:wrap;justify-content:center;font-size:12px}
#rmReader .brv-legend span{display:inline-flex;gap:5px;align-items:center}
#rmReader .brv-legend i{display:inline-block;width:10px;height:10px;border-radius:3px}
#rmReader .brv-timeline{list-style:none;border-left:2px solid #dce3eb;padding-left:24px}
#rmReader .brv-timeline li{position:relative;margin-bottom:16px;display:grid;gap:4px}
#rmReader .brv-timeline li:before{content:'';position:absolute;left:-31px;top:7px;width:11px;height:11px;border-radius:50%;background:#2563eb}
#rmReader .brv-flow{display:flex;flex-wrap:wrap;gap:10px}
#rmReader .brv-flow-node{flex:1 1 150px;border:1px solid #dce3eb;padding:12px;border-radius:10px;display:grid;gap:4px}
#rmReader .brv-flow-links{padding-left:20px;font-size:13px}
#rmReader .brv-note{font-size:12px;color:#64748b}
`;
style.textContent += `#rmReader .rm-python-section{padding:10px 0 16px;border-bottom:1px solid #e5eaf2}#rmReader .rm-python-section:last-child{border-bottom:0;padding-bottom:0}#rmReader .rm-python-section h4{font-size:15px;color:#1d3554;margin:0 0 8px}#rmReader .rm-python-section .rm-original-text{font-size:15px;line-height:1.75}`;
document.head.appendChild(style);
const cards = panel.querySelector('#rmCards'), meta = panel.querySelector('#rmMeta');
const more = panel.querySelector('#rmMore'), input = panel.querySelector('#rmQuery');
const recordingsButton = panel.querySelector('#rmRecordings');
const broker = () => category === '券商報告';
const marketOf = r => String(r.market || 'TW').toUpperCase();
const originalType = r => clean(r.original_type).toLowerCase();
function reportCategory(r) {
  if (marketOf(r) === 'US') return '美股';
  if(r.source_kind==='business')return isIndustryReport(r) ? '產業報告' : '券商報告';
  if (r.source_kind === 'broker') {
    const type=clean(r._liveBroker?.report_type || r.report_type).toLowerCase();
    return ['sector','theme'].includes(type) || (!type && clean(r.category)==='產業研究')
      ? '產業報告' : '券商報告';
  }
  const c=clean(r.category);
  if (c==='產業研究') return '產業報告';
  if (c==='法說／訪談') return '法說／訪談';
  if (c==='市場情報') return '市場情報';
  // Backward-compatible fallback for older metadata.
  return ['法說會','call memo'].includes(originalType(r))?'法說／訪談':'市場情報';
}
function inCategory(r) {
  const c=reportCategory(r);
  if (category==='全部') return c!=='美股';
  // Broker tab includes all Taiwan broker-source reports, including sector/theme.
  if (category==='券商報告') return marketOf(r)!=='US' && (r.source_kind==='broker'||r.source_kind==='business');
  if (category==='法說／訪談' && recordingsOnly) return c===category && clean(r.source)==='業務提供會議錄音';
  return c===category;
}

function heading(r) {
  const codes=stockCodes(r.ticker);
  const multi=r.is_multi_company || codes.length>1;
  let title=clean(r.title)||clean(r.company);
  title=title.replace(/[（(]多檔聚合[）)]\s*/g,'').trim();
  if(multi){
    title=title.replace(/(?:\s*[;；、]?\s*\d{4,6}\.(?:TWO|TW))+\s*$/i,'').trim();
    const ticker=clean(r.ticker);if(ticker && title.endsWith(ticker))title=title.slice(0,-ticker.length).trim();
    return title || '多公司研究報告';
  }
  if(codes.length===1){
    const name=companyNames.get(codes[0])||clean(r.company);
    if(!title || /^(?:\d{4}|[1-4]Q\d{2})(?:\s+\d{4,6})?$/.test(title))title=name;
    if(title===name)return `${name} ${codes[0]}`;
  }
  return title||'研究資料';
}
function readableText(value,r) {
  let text=clean(value);
  // Parse list serialization, rather than stripping quotation marks from prose.
  if(text.startsWith('[')){try{const v=JSON.parse(text);if(Array.isArray(v)&&v.every(x=>typeof x==='string'))text=v.join('\n\n')}catch(_){}}
  text=text.replace(/\r\n?/g,'\n');
  const codes=stockCodes(r.ticker);
  const names=codes.map(c=>companyNames.get(c)).filter(Boolean);
  const escapeRE=x=>x.replace(/[.*+?^${}()|[\]\\]/g,'\\$&');
  const starts=names.map(escapeRE).join('|');
  if(starts){
    text=text.replace(new RegExp('([;；]|[\\n])\\s*(?=(?:📌\\s*)?(?:'+starts+'))','g'),'\n\n');
    text=text.replace(new RegExp('([:：])\\s*(?=(?:'+starts+')[（(]\\d)','g'),'$1\n\n');
  }
  text=text.replace(/\s*📌\s*/g,'\n\n📌 ');
  text=text.split('\n').map(line=>{
    if(!/[\u3400-\u9fff]/.test(line))return line;
    return line.replace(/,/g,(c,i,t)=>/\d/.test(t[i-1]||'')&&/\d/.test(t[i+1]||'')?',':'，').replace(/;/g,'；').replace(/:/g,'：');
  }).join('\n');
  return text.replace(/\n{3,}/g,'\n\n').trim();
}
// Reflow PDF physical line breaks only; keep headings, lists and real paragraphs.
function readableProse(value,r) {
  const raw=String(value||'').replace(/\r\n?/g,'\n');
  const lines=raw.split('\n');
  const wrapped=lines.filter(x=>x.trim().length>=28).length>=3;
  if(!wrapped)return readableText(raw,r);
  const out=[];
  const heading=x=>/^(?:[\-•●📌📍]|\d+[.、]\s|Q&A|重點摘要|營運成果|營運展望|投資建議|評論及分析|重要訊息|【|\|)/.test(x)
    || /^[\u3400-\u9fffA-Za-z\-]+\s*[（(]\d{4}/.test(x)
    || /^(?:\d{4}\s*[\u3400-\u9fff]|[1-4]Q\d{2}(?:\s+[1-4]Q\d{2}){2})/.test(x);
  for(const line of lines){
    const t=line.trim(),prev=out[out.length-1]||'';
    if(t&&prev&&prev.length>=28&&!/[。！？：:]$/.test(prev)&&!heading(t)&&!heading(prev)
      && /[\u3400-\u9fff]/.test(prev)&& !/\t|\s{3,}/.test(line)){
      const sep=/[A-Za-z0-9]$/.test(prev)&&/^[A-Za-z0-9]/.test(t)?' ':'';
      out[out.length-1]=prev+sep+t;
    }else out.push(t);
  }
  return readableText(out.join('\n'),r);
}
function companyList(r) {
  const codes=stockCodes(r.ticker);
  if(codes.length<2)return '';
  return `<details class="rm-company-list"><summary>涵蓋 ${codes.length} 家公司</summary>${codes.map(c=>`<div>${highlight((companyNames.get(c)||'')+' '+c)}</div>`).join('')}</details>`;
}
function summary(r) {return clean(r.story || r.summary || r.title);}
function classify(r) { return reportCategory(r); }

function highlight(t) {
  const text=String(t ?? '');
  if (!query.trim()) return esc(text);
  const terms=new Set(searchTerms());
  for(const term of [...terms]) {
    for(const code of companyAliases.get(term)||[]) {
      terms.add(code);
      if(companyNames.get(code))terms.add(companyNames.get(code));
    }
  }
  const patterns=[...terms].filter(Boolean).sort((a,b)=>b.length-a.length).map(term=>{
    const safe=term.replace(/[.*+?^${}()|[\]\\]/g,'\\$&');
    return /^\d+$/.test(term)?`(?<![\\d.,])${safe}(?!\\d|[.,]\\d)`:safe;
  });
  if(!patterns.length)return esc(text);
  const regex=new RegExp(patterns.join('|'),'gi');
  let result='',offset=0;
  for(const match of text.matchAll(regex)) {
    if(/^\d{4,6}$/.test(match[0]) && companyNames.has(match[0])){
      const left=text.slice(0,match.index).replace(/[\s(（]+$/,'');
      const right=text.slice(match.index+match[0].length);
      if(!left.endsWith(companyNames.get(match[0])) && !/^(?:\.TWO?|\s+TT)\b/i.test(right))continue;
    }
    result+=esc(text.slice(offset,match.index))+`<mark class="rm-hit">${esc(match[0])}</mark>`;
    offset=match.index+match[0].length;
  }
  return result+esc(text.slice(offset));
}
const normalizeSearch = x => clean(x).normalize('NFKC').toLowerCase().replace(/臺/g,'台').trim();
const companyAliases = new Map();
const companyNames = new Map();
// Only parse ticker fields here. A number in a price, date or revenue table
// is never evidence that the report covers that issuer.
function stockCodes(value) {
  const codes=normalizeSearch(value).split(/[、,;/|，；\n]+/).flatMap(part=>{
    const match=part.trim().match(/^(\d{4,6})(?:\s*\.?\s*(?:two?|tt))?$/);
    return match ? [match[1]] : [];
  });
  return [...new Set(codes)];
}
function registerCompany(code,name,aliases=[]) {
  if (!/^\d{4,6}$/.test(code)) return;
  if (name) companyNames.set(code,clean(name));
  for (const alias of [code,code+'.TW',code+'.TWO',code+' TT',name,...aliases]) {
    const key=normalizeSearch(alias);if (!key) continue;
    if (!companyAliases.has(key)) companyAliases.set(key,new Set());
    companyAliases.get(key).add(code);
  }
}
function reportData(r) {return r._business?.ai || r._liveBroker || r;}
function isIndustryReport(r) {
  const type=normalizeSearch(reportData(r).report_type);
  if(type==='company')return false;
  return ['sector','theme','industry'].includes(type) ||
    r.category==='產業研究' || r._business?.industry_report===true;
}
function isSharedReport(r) {
  const b=reportData(r);
  if(isIndustryReport(r) || r.is_multi_company || b.is_multi_company ||
     ['multi','multi_company','composite'].includes(normalizeSearch(b.report_type)))return true;
  if(b.report_type==='company')return false;
  return stockCodes(b.ticker||r.ticker).length>1 ||
    /產業主題場|產業論壇|產業展望|產業\(專家座談\)|多檔聚合|^\(產業\)/.test(normalizeSearch(r.company));
}
let coverageCache=new WeakMap();
const mentionPatterns=new Map();
function buildCompanyAliases(registry) {
  companyAliases.clear();companyNames.clear();coverageCache=new WeakMap();mentionPatterns.clear();
  for (const [code,entry] of Object.entries(registry||{})) {
    const aliases=entry.aliases||[];
    registerCompany(code,entry.name,[...aliases,...aliases.filter(a=>a.endsWith('股份有限公司')).map(a=>a.slice(0,-6))]);
  }
  for (const r of rows) {
    if(marketOf(r)!=='TW'||isSharedReport(r))continue;
    const b=reportData(r), codes=stockCodes(b.ticker||r.ticker), name=clean(b.name||r.company);
    if (codes.length===1 && name && !companyNames.has(codes[0]) && !/[、;；]/.test(name)) registerCompany(codes[0],name);
  }
}
// The same name can be an ordinary word, e.g. 數字 (5287), or a broker.
// Require a structured issuer, full name or exchange-qualified ticker then.
const ambiguousNames=new Set('數字 大量 世界 三星 統一 新產 新興 台南 互動 全新 精確 全國 中華 國產 冠軍 兆豐 永豐金 國泰金 巨大 新鋼 大成 合一 百一 資通 至上 第一 金融'.split(' '));
function issuerPattern(code) {
  if(mentionPatterns.has(code))return mentionPatterns.get(code);
  const escape=s=>s.replace(/[.*+?^${}()|[\]\\]/g,'\\$&');
  const patterns=['(?<![a-z0-9.,])'+code+'(?:\\.|[ \\t]+)(?:two?|tt)(?![a-z0-9])'];
  for(const [name,ids] of companyAliases){
    if(ids.size!==1 || !ids.has(code) || /^\d/.test(name) || ambiguousNames.has(name))continue;
    if(/^[a-z]/.test(name)){
      if(name.length>2)patterns.push('(?<![a-z0-9])'+escape(name)+'(?![a-z0-9])');
    }else if(name.length>=2){
      // Searching 長榮 or 長榮航 must not match 長榮航太.
      const longer=[...companyNames].filter(([k,n])=>k!==code && normalizeSearch(n).startsWith(name))
        .map(([,n])=>escape(normalizeSearch(n).slice(name.length))).filter(Boolean);
      patterns.push(escape(name)+(longer.length?'(?!'+longer.join('|')+')':''));
    }
  }
  const pattern=new RegExp(patterns.join('|'));
  mentionPatterns.set(code,pattern);
  return pattern;
}
function coversCompany(r,code) {
  if(!coverageCache.has(r))coverageCache.set(r,reportCompanies(r));
  const {subjects,body}=coverageCache.get(r);
  return subjects.has(code) || !!body && issuerPattern(code).test(body);
}
function reportCompanies(r) {
  const b=reportData(r), shared=isSharedReport(r);
  const ticker=clean(b.ticker||r.ticker);
  const subjects=new Set(stockCodes(ticker));
  let body='';
  const name=clean(b.name||r.company);
  // Never expand a single-stock report to its peers or customers.
  function addName(name){
    const ids=companyAliases.get(normalizeSearch(name));
    if(ids?.size===1)subjects.add([...ids][0]);
  }
  if(!ticker || shared)name.split(/[、,;；]/).forEach(addName);
  if(shared){
    for(const code of r._business?.covered_tickers || b.covered_tickers || [])subjects.add(code);
    const list=value=>Array.isArray(value)?value:[];
    for(const entry of [...list(b.stock_views),...list(b.beneficiaries)]){
      if(entry?.ticker)stockCodes(entry.ticker).forEach(code=>subjects.add(code));
      else if(entry?.name)addName(entry.name);
    }
    body=normalizeSearch(searchValue([b.title,b.summary,b.story,b.full_text,b.full_text_2,b.full_text_3,
      b.industry_sections,b.research_sections,b.detail,b.key_points,b.beneficiaries,b.stock_views,
      b.recommendation_headlines,b.visualizations,list(b.financial_forecasts).map(f=>[f?.scope,f?.evidence])]));
  }else if(!ticker && !subjects.size && r._business && !r._business.ai){
    // A few older PDF filenames have an empty ticker because their ticker
    // looks like a year, such as 華南投顧-2002-中鋼 or 中鋼(2002).
    const title=normalizeSearch(r.title);
    for(const [,code] of title.matchAll(/(?<!\d)(\d{4})(?!\d)/g)){
      const company=normalizeSearch(companyNames.get(code));
      if(company && title.includes(company))subjects.add(code);
    }
  }
  return {subjects,body};
}
function searchTerms() {
  const q=normalizeSearch(query);
  return companyAliases.has(q) ? [q] : q.split(/\s+/).filter(Boolean);
}
const topicBodies = new Map(), searchBuckets = new Map();
let topicSearching=false, topicSearchError='';
function isCompanyTerm(term) {
  return companyAliases.has(term) || /^\d{4,6}(?:\.(?:tw|two))?$/.test(term);
}
function searchValue(value) {
  if(Array.isArray(value))return value.map(searchValue).join(' ');
  if(value && typeof value==='object')return Object.values(value).map(searchValue).join(' ');
  return typeof value==='string' || typeof value==='number' ? String(value) : '';
}
function reportSearchText(r) {
  const b=r._liveBroker||r;
  const fields=['company','name','ticker','stock_id','source','broker','source_name',
    'summary','story','full_text','full_text_2','full_text_3','revenue','eps','inventory',
    'utilization','guidance','trend','numbers','rating_target','title','report_title',
    'industry','sector','detail','industry_sections','research_sections','visualizations','key_points','forecast_changes','risks','beneficiaries',
    'ai_research','display'];
  return fields.map(k=>searchValue(b[k])).join(' ').replace(/\s+/g,' ');
}
function topicText(r) {
  return normalizeSearch(reportSearchText(r)+' '+(topicBodies.get(r.id)||''));
}
function matching(r) {
  if (!inCategory(r) || (selectedDay && r.date!==selectedDay)) return false;
  if (!query.trim()) return true;
  return searchTerms().every(term=>{
    if(isCompanyTerm(term)){
      if(marketOf(r)!=='TW')return false;
      const codes=companyAliases.get(term)||[term.split('.')[0]];
      return [...codes].some(code=>coversCompany(r,code));
    }
    if(r._business){
      const b=r._business;
      return normalizeSearch([b.company,b.ticker,b.title,b.filename,b.broker,searchValue(b.ai)].join(' ')).includes(term);
    }
    return topicText(r).includes(term);
  });
}
function appendCoverage(card,r) {
  if(!query || !isSharedReport(r))return;
  const matched=new Set();
  for(const term of searchTerms()){
    if(!isCompanyTerm(term))continue;
    for(const code of companyAliases.get(term)||[term.split('.')[0]]){
      if(coversCompany(r,code))matched.add([companyNames.get(code),code].filter(Boolean).join(' '));
    }
  }
  if(!matched.size)return;
  const note=document.createElement('div');
  note.className='rm-coverage';
  note.textContent=(isIndustryReport(r)?'產業報告':'多檔報告')+' · 涵蓋 '+[...matched].join('、');
  const header=card.querySelector('.report-meta,.rm-sub');
  if(header)header.after(note);else card.prepend(note);
}
function topicSnippet(r) {
  const terms=searchTerms().filter(t=>!isCompanyTerm(t));
  if(!terms.length)return '';
  const text=topicBodies.get(r.id)||reportSearchText(r);
  const normalized=normalizeSearch(text);
  return terms.filter(t=>!normalizeSearch(summary(r)).includes(t)).map(t=>{
    const at=normalized.indexOf(t);
    if(at<0)return '';
    const start=Math.max(0,at-70),end=Math.min(text.length,at+t.length+150);
    return (start?'…':'')+text.slice(start,end)+(end<text.length?'…':'');
  }).filter(Boolean).join('\n');
}
function matchedSummary(r) {
  const codes=new Set(searchTerms().flatMap(t=>[...(companyAliases.get(t)||[])]));
  if (!codes.size || !(r.is_multi_company || stockCodes(r.ticker).length>1)) return summary(r);
  const names=[...codes].flatMap(c=>[companyNames.get(c),c]).filter(Boolean);
  const chunks=summary(r).split(/\n+|[；;]/).filter(t=>names.some(n=>t.includes(n)));
  return chunks.length ? chunks.join('\n\n') : '本報告涵蓋 '+[...codes].map(c=>(companyNames.get(c)||'')+' '+c).join('、')+'，請開啟全文查看相關段落。';
}
function render(linkedBroker = null) {
  recordingsButton.hidden = category !== '法說／訪談';
  recordingsButton.setAttribute('aria-pressed', String(recordingsOnly));
  panel.querySelectorAll('[data-category]').forEach(b => b.classList.toggle('active',b.dataset.category===category));
  if (!loaded && !previewing) { meta.textContent='載入研究報告中…'; return; }
  const found = rows.filter(matching);
  const counts = Object.fromEntries(categories.slice(1).map(c => [c,found.filter(r => classify(r)===c).length]));
  meta.textContent = `${query ? '搜尋結果' : category}｜${found.length} 筆` + (query ? '｜'+Object.entries(counts).map(([k,v])=>`${k} ${v}`).join('・') : '');
  if (previewing) meta.textContent = `最新 ${found.length} 筆｜其餘報告載入中…`;
  if(query && topicSearching)meta.textContent+='｜搜尋全文中…';
  if(query && topicSearchError)meta.textContent+='｜'+topicSearchError;
  cards.replaceChildren();
  const grouped = new Map();
  for (const m of found) {const day=m.date||'日期未明';if(!grouped.has(day))grouped.set(day,[]);grouped.get(day).push(m)}
  // A notification can refer to a day beyond the initial 30 groups.
  // Keep intervening dates collapsed and render only the linked day and the first day.
  if (linkedBroker) {
    const index = [...grouped.keys()].indexOf(linkedBroker.date || '日期未明');
    limit = Math.max(limit, index + 1);
  }
  let n=0;
  for (const [day, group] of grouped) {
    if (n >= limit) break;
    group.sort(compareWithinDay);
    const details=document.createElement('details');details.className='report-date-group rm-date-group';
    if (query || selectedDay || n===0 || (linkedBroker && group.includes(linkedBroker))) details.open=true;
    const head=document.createElement('summary');head.className='report-date-head';
    head.innerHTML=`<span><b>${esc(dateLabel(day))}</b> <small>${group.length} 份報告</small></span><span class="report-date-arrow">⌄</span>`;
    details.appendChild(head);
    const body=document.createElement('div');body.className='report-date-body';
    const fillGroup=()=>{
    if(body.dataset.rendered)return;
    body.dataset.rendered='1';
    for (const m of group) {
      const card=document.createElement('article');card.className='rm-card report-v2-card';card.dataset.rmKey=String(m.id);
      if(m._business){window.MergedBusinessReports.renderCard(card,m._business);appendCoverage(card,m);body.appendChild(card);continue;}
      const story=readableText(matchedSummary(m),m);
      const snippet=topicSnippet(m);
      const hitHTML=snippet?`<div class="rm-story"><strong>關鍵字相關內文</strong><br>${highlight(snippet)}</div>`:'';
      if (m.source_kind === 'broker' && m._liveBroker) {
        card.classList.add('rm-broker-card');
        const b=m._liveBroker;
        card.dataset.reportId = String(b.id ?? '');
        const bullet=Array.isArray(b.summary)?b.summary:[];
        const finance=window.MergedBusinessReports?.financialHtml?.(b)||'';
        const forecastNotes=Array.isArray(b.forecast_changes)?b.forecast_changes:[];
        const forecastText=finance&&forecastNotes.length?'<details class="rm-forecast-original"><summary>查看原有財測調整文字</summary><ul>'+forecastNotes.map((x,i)=>'<li>'+researchPoint(x,i)+'</li>').join('')+'</ul></details>':'';
        const financeBlock=finance?'<section><h4>財務與營運數據</h4>'+finance+forecastText+'</section>':'';
        const target=b.validation_status==='needs_review'?'':(b.target_price_new==null?'':`目標價 ${esc(b.target_price_old!=null?b.target_price_old+' → ':'')}${esc(b.target_price_new)}`);
        card.innerHTML=`<div class="report-broker">${highlight(b.broker||'券商研究')}</div><div class="report-title">${highlight((b.name||b.title||'券商報告')+(b.ticker?' '+b.ticker:''))}</div><div class="report-meta">${b.rating?`<span class="report-chip">${highlight(b.rating)}</span>`:''}${target?`<span class="report-chip report-target">${target}</span>`:''}<span class="report-chip">報告日期 ${esc(b.date||m.original_date||m.date)}</span></div>${bullet.length?`<ul class="report-summary">${bullet.map(x=>`<li>${highlight(x)}</li>`).join('')}</ul>`:''}<details class="report-details"><summary>查看完整摘要</summary><div class="report-details-body">${window.IndustrySummary?.applies(b) ? window.IndustrySummary.render(b, highlight) : `${window.IndustrySummary?.research(b,highlight) || (b.detail?`<p>${highlight(b.detail)}</p>`:'')}${(finance?['key_points','risks']:['key_points','forecast_changes','risks']).map(k=>Array.isArray(b[k])&&b[k].length?`<ul>${b[k].map((x,i)=>`<li>${researchPoint(x,i)}</li>`).join('')}</ul>`:'').join('')}`}${financeBlock}${b.source_url?`<a href="${esc(b.source_url)}" target="_blank" rel="noopener">查看原始報告</a>`:''}</div></details>`;
        const detailBody=card.querySelector('.report-details-body');
        const disclosure=card.querySelector('.report-details');
        if(detailBody && disclosure && Array.isArray(b.visualizations) && b.visualizations.length){
          const visual=document.createElement('div');visual.className='rm-broker-visuals';
          detailBody.prepend(visual);
          const draw=()=>{if(!disclosure.open||visual.dataset.drawn||!window.BrokerReportCharts?.render)return;try{window.BrokerReportCharts.render(visual,b.visualizations);visual.dataset.drawn='1';}catch(e){console.warn('Broker visuals unavailable',e);}};
          disclosure.addEventListener('toggle',draw);draw();
        }
        if(hitHTML)card.insertAdjacentHTML('beforeend',hitHTML);
        appendCoverage(card,m);attachReportSpeech(card,m);body.appendChild(card);continue;
      }
      card.innerHTML=`<div class="rm-title">${highlight(heading(m))}</div><div class="rm-sub">${esc(m.date)} · ${highlight(m.source)} · <span class="rm-type">${esc(classify(m))}</span></div>${companyList(m)}<div class="rm-story">${highlight(story)}</div>${hitHTML}<button type="button" class="rm-open">閱讀全文 →</button>`;
      card.querySelector('button').addEventListener('click',()=>openReader(m));appendCoverage(card,m);attachReportSpeech(card,m);body.appendChild(card);
    }
    };
    if(details.open)fillGroup();
    else details.addEventListener('toggle',()=>{if(details.open)fillGroup();});
    details.appendChild(body);cards.appendChild(details);n++;
  }
  more.hidden=grouped.size<=limit;
  if (!found.length) cards.innerHTML=`<div class="rm-empty">${previewing?'報告載入中…':'沒有符合條件的報告'}</div>`;
  updateDateLabel();
}
async function topicCandidates(term) {
  // ASCII bigrams use the existing sync-generated index. Other text is verified
  // directly so Unicode normalization cannot silently exclude a valid report.
  if(term.length<2 || /[^\x20-\x7e]/.test(term))return indexRows;
  try {
    const grams=[...new Set(Array.from({length:term.length-1},(_,i)=>term.slice(i,i+2)))];
    const lists=await Promise.all(grams.map(async gram=>{
      const bucket=(gram.charCodeAt(0)+2*gram.charCodeAt(1))%(manifest.search_buckets||64);
      if(!searchBuckets.has(bucket))searchBuckets.set(bucket,
        fetchJSON(`./data/research_search/${String(bucket).padStart(2,'0')}.json`)
          .catch(e=>{searchBuckets.delete(bucket);throw e}));
      return new Set((await searchBuckets.get(bucket))[gram]||[]);
    }));
    return indexRows.filter((r,i)=>lists.every(ids=>ids.has(i)));
  } catch(e) {
    // A missing index must not silently turn into zero results.
    return indexRows;
  }
}
async function fullTextSearch() {
  const seq=++searchSeq;
  searchHits=null;topicSearchError='';
  const terms=searchTerms().filter(t=>!isCompanyTerm(t));
  topicSearching=loaded && terms.length>0;
  render();
  if(!topicSearching)return;
  try {
    const candidates=(await Promise.all(terms.map(topicCandidates))).flat();
    if(seq!==searchSeq)return;
    const files=[...new Set(candidates.filter(r=>r.file && !topicBodies.has(r.id)).map(r=>r.file))];
    for(const file of files) {
      const records=await shard(file);
      if(seq!==searchSeq)return;
      for(const r of records)topicBodies.set(String(r.id),reportSearchText(r));
    }
  } catch(e) {
    if(seq===searchSeq)topicSearchError='部分全文讀取失敗，請重新搜尋';
    console.warn('全文搜尋失敗',e);
  } finally {
    if(seq===searchSeq){topicSearching=false;render();sync();}
  }
}
function updateDateLabel(){const el=panel.querySelector('#rmDateLabel');if(el)el.textContent=selectedDay||'全部日期'}
function drawCalendar(){
  const host=panel.querySelector('#rmCalendar');if(!host)return;
  const valid=rows.filter(inCategory);const dates=new Set(valid.map(r=>r.date));
  const first=valid.find(r=>/^\d{4}-\d{2}-\d{2}$/.test(r.date));
  if(!calendarMonth)calendarMonth=(first?.date||new Date().toISOString().slice(0,10)).slice(0,7);
  const [y,m]=calendarMonth.split('-').map(Number);const firstDay=new Date(y,m-1,1).getDay();const days=new Date(y,m,0).getDate();
  const cells=Array.from({length:firstDay},()=>'<span></span>');
  for(let d=1;d<=days;d++){const date=`${y}-${String(m).padStart(2,'0')}-${String(d).padStart(2,'0')}`;cells.push(`<button type="button" data-rm-day="${date}" class="${selectedDay===date?'selected':''}">${d}${dates.has(date)?'<i></i>':''}</button>`)}
  host.innerHTML=`<div class="rm-cal-head"><button type="button" data-rm-month="-1">❮</button><strong>${y} 年 ${m} 月</strong><button type="button" data-rm-month="1">❯</button></div><div class="rm-cal-grid">${['日','一','二','三','四','五','六'].map(x=>`<b>${x}</b>`).join('')}${cells.join('')}</div><div class="rm-cal-foot"><button type="button" data-rm-action="today">今天</button><button type="button" data-rm-action="clear">清除</button><button type="button" data-rm-action="done">完成</button></div>`;
}
async function fetchJSON(url) {
  // Resolve paths against the site root rather than the current browser URL.
  const target = new URL(url, document.baseURI).href;
  if (['./data/reports.json','./data/research_meta.json'].includes(url) && window.fetchSharedJson) return window.fetchSharedJson(url);
  let response;
  try { response = await (/\/research_(?:shards|search)\//.test(url) ? fetch(target, {cache:'no-cache'}) : window.siteFetch(url)); }
  catch (e) { throw Error(`網路讀取失敗 (${url}): ${e.message}`); }
  if (!response.ok) throw Error(`HTTP ${response.status} (${url})`);
  try { return await response.json(); }
  catch (e) { throw Error(`JSON 解析失敗 (${url}): ${e.message}`); }
}
async function shard(file) {
  if(!file) throw Error('缺少原文資料檔案');
  const filename=String(file).trim();
  // Manifest filenames are flat filenames, not arbitrary paths.
  if (!filename || filename==='.' || filename==='..' || /[/\\\x00-\x1f]/.test(filename)) throw Error('原文資料檔名格式錯誤');
  if(!cache.has(filename)) {
    const task=fetchJSON(`./data/research_shards/${encodeURIComponent(filename)}`)
      .then(x=>{if(!Array.isArray(x.items))throw Error('原文分片資料格式錯誤');return x.items})
      .catch(e=>{cache.delete(filename);throw e});
    cache.set(filename,task);
    if(cache.size>5)cache.delete(cache.keys().next().value);
  }
  return cache.get(filename);
}
function section(title,body) {return `<section class="rm-section"><h3>${esc(title)}</h3>${body}</section>`}
function rawTexts(r) {
  const d=r.display||{};
  const list=[d.full_text ?? r.full_text,d.full_text_2 ?? r.full_text_2,d.full_text_3 ?? r.full_text_3].map(clean).filter(Boolean);
  return [...new Set(list)];
}
let aiDirectPromise;
function loadAiDirect(){
  return aiDirectPromise ||= fetchJSON('./data/research_ai_render.json').then(x=>x.items||{}).catch(e=>{console.warn('[research reader] global AI JSON unavailable; use AI embedded in report shard',e);return {};});
}
// Only short, explicitly authored bullet points receive emphasis. Keep the
// complete sentence (including dates, forecast qualifiers and risks).
function researchPoint(text, index=0) {
  const value=String(text||'');
  const html=highlight(value);
  return index<2 && value.length<=80 && !html.includes('<mark')
    ? `<span class="research-emphasis">${html}</span>` : html;
}
// Presentation only: remove parenthetical audio references, not dates, durations or financial values.
function cleanAudioReferences(value){
  if(typeof value!=='string')return value;
  const stamp=String.raw`(?:\d{1,3}:)?\d{1,2}:\d{2}(?:\.\d+)?`;
  const range=stamp+String.raw`(?:\s*[–—－~～至\-]\s*`+stamp+String.raw`)?`;
  const refs=new RegExp('[（(\\[［〔]\\s*(?:(?:法說|論壇|會議)?\\s*(?:逐字稿(?:及雙模型回聽)?|會議)\\s*)?'+range+'(?:\\s*[、,，;；]\\s*'+range+')*\\s*[）)\\]］〕]','g');
  return value.replace(refs,'').replace(/[ \t]+([。；，])/g,'$1').trim();
}
function cleanResearchDisplay(value){
  if(typeof value==='string')return cleanAudioReferences(value);
  if(Array.isArray(value))return value.map(cleanResearchDisplay);
  if(value&&typeof value==='object')return Object.fromEntries(Object.entries(value).map(([k,v])=>[k,cleanResearchDisplay(v)]));
  return value;
}
// Editorial corrections scoped to the exact cached report and matching original text.
function correctMeetingArticle(content, reportId){
  if(!content||!Array.isArray(content.blocks))return content;
  const archiveEdits={
  "line-d89fbc294f54b0954055": [
    [
      "同段後文的「Wi-Fi A」及「50G 的這個激光」也屬術語待核對，相關規格與出貨先後仍待釐清。",
      "相關新產品的規格與出貨先後仍待確認。"
    ],
    [
      "5G 產品在逐字稿另有「5G FW」「5G FWB」「5G FWI」「5G SW」及「5GXW」等拼寫，均屬術語待核對。",
      ""
    ],
    [
      "此處逐字稿寫作「DDR4」與「EMC」，Excel 摘要將後者列作「eMMC」，術語待核對。",
      "相關記憶體包括 DDR4 與 eMMC。"
    ],
    [
      "公司舉例，一款智慧家庭設備每台記憶體成本可能增加 50～100 美元，逐字稿稱「基上格」，Excel 摘要列為「Gigabit 路由器」，術語待核對。",
      "公司以 Gigabit 路由器為例，每台記憶體成本可能增加 50～100 美元。"
    ],
    [
      "合作方名稱分別轉寫為「Silex」與「S-Y-L-U-X」，雷達規格轉寫為「77-79G」，均屬術語待核對。",
      "合作方名稱及雷達規格尚未確認。"
    ],
    [
      "逐字稿同時出現「HAI」「Edge AI」與「Age AI」，Excel 展望採「Edge AI」，術語待核對。",
      ""
    ],
    [
      "2027 年下半年的營收期望出現在逐字稿的「HAI」段落。",
      "公司期待 Edge AI 於 2027 年下半年開始貢獻營收。"
    ],
    [
      "AI 逐字稿及附帶的 AI 解讀報告均載為 3.46 元，所附精準回聽的 large-v3 與 large-v2 均轉寫為 3.16 元。",
      "第三季 EPS 尚有 3.46 元與 3.16 元兩種數值，須以正式財報確認。"
    ]
  ],
  "line-c0059260bcd20e609508": [
    [
      "公司在特定料件的追問中表示大客戶採客供，但該料件在逐字稿寫作「祖安溪」，術語待核對，客供適用範圍仍待確認。",
      "公司表示大客戶採客供，適用料件及範圍仍待確認。"
    ],
    [
      "逐字稿隨後在比較成長時寫作「400T」，與前述「400G」不同，術語待核對，兩者的成長比較仍待確認。",
      "400G 的相對成長幅度仍待確認。"
    ],
    [
      "提問者以「NPO 跟 CPO」描述該組織，欄位摘要也把公司自 2026 年下半年切入的方向記為「CPO／光收發模組」，但原始逐字稿將公司回覆記為「CPU 跟 Optical Transceiver」及「NPO、CPU」。CPU／CPO 術語待核對，各光收發方案的產品對應與出貨先後仍待確認。",
      "公司自 2026 年下半年切入光收發模組開發，並參與 OpenCPX MSA。各 NPO、CPO 方案的產品對應與出貨先後尚未確認。"
    ],
    [
      "同段另提到「4.0」，指涉術語待核對。",
      "具體規格尚未確認。"
    ],
    [
      "會後原始逐字稿保留了「MaxLinear」，另出現「Blocom」、「PROCON」及「4.0」，摘要則把規格寫為「Wi-Fi 4.0」並註明轉寫不清。廠商拼寫及規格術語待核對。",
      "Cable Modem 相關競爭涉及 MaxLinear 與 Broadcom，具體規格尚未確認。"
    ]
  ],
  "line-b2dc5e69af3fcb73ded9": [
    [
      "該段逐字稿記為「TA1」，術語待核對。",
      "具體產品名稱尚未確認。"
    ],
    [
      "工業零件方面，公司指出卡特彼勒客戶及逐字稿所稱「YAMA」的柴油發電機需求明顯增加，並連結至資料中心與基礎建設用電。Excel 摘要將「YAMA」記為洋馬，客戶名稱術語待核對。逐字稿在工業零件段落寫作「供應這些柴油發電機給他們」，實際供貨品項及範圍待核對。",
      "工業零件方面，公司指出卡特彼勒與洋馬的柴油發電機需求明顯增加，主要與資料中心及基礎建設用電相關。實際供貨品項及範圍仍待確認。"
    ],
    [
      "中國獲利口徑方面，Excel 摘要寫作「營業利益率」未下降，逐字稿則記為「營業率」未下降，術語待核對。",
      "中國業務的營業獲利表現未下降，具體利潤率口徑尚未確認。"
    ]
  ],
  "line-8006ab9c3cd7c31b7e30": [
    [
      "「BD」前句明列 ABF 與 BT，該列用語仍列為術語待核對。",
      ""
    ],
    [
      "「FTC」與欄位摘要的 FPC 亦列為術語待核對。",
      ""
    ],
    [
      "IoT 段落將占比由 24% 降至 18%，營收下降 2%，其中原詞「GDP」的指涉列為術語待核對。",
      "IoT 相關占比由 24% 降至 18%，營收下降 2%，細項口徑尚未確認。"
    ],
    [
      "欄位摘要列汽車占比 4%、營收成長 23%，逐字稿的「Otto」列為術語待核對。",
      "汽車應用占比 4%、營收成長 23%。"
    ],
    [
      "逐字稿在同一組問答使用「ABS」「AIGP」「AII-C」「NASIC」，並另提及「GPU」與「Hyperscale」。術語待核對，比例的分母與比較範圍仍有待釐清。",
      "ABF 的 AI GPU 與 Hyperscale ASIC 高階產品可能各占約半數，比例分母及比較範圍尚未確認。"
    ],
    [
      "欄位摘要將策略性調價歸為 ABF，逐字稿提問處使用「ABS」，術語待核對。",
      "策略性調價主要針對 ABF。"
    ],
    [
      "就合約安排，提問方以投資相關費用與預付款兩種做法舉例，所指合約轉寫為「MBE」，術語待核對。",
      "提問方以投資相關費用及預付款兩種合約安排舉例，具體合約類型尚未確認。"
    ],
    [
      "欄位摘要指出 BT 價格的參考性有限，逐字稿在談價格時另寫「VT」，術語待核對；同段「BT 收益是 7.3% 左右」的指標待核。",
      "BT 價格的參考性有限；另提及約 7.3% 的數值，指標口徑尚未確認。"
    ],
    [
      "另有提問以「ABEM」詢問全年 AI 占比是否達 70%，術語待核對，該比率仍待公司確認。",
      "另有提問詢問全年 AI 占比是否達 70%，適用產品範圍及比率仍待公司確認。"
    ],
    [
      "逐字稿在比較毛利率時寫為「ABM」與「Zen」，術語待核對，細項比較對象仍待釐清。",
      "毛利率的細項比較對象尚未確認。"
    ],
    [
      "逐字稿在產能不足的句子寫為「Cohort」，另在討論研發機會成本時出現「COWAS」，兩處均列術語待核對。",
      "相關產能限制主要涉及 CoWoS；研發機會成本的具體比較範圍尚未確認。"
    ],
    [
      "提問前提在逐字稿寫為「APF」，欄位摘要列為 ABF，術語待核對，實際稼動率仍待公司確認。",
      "提問涉及 ABF 產能，實際稼動率仍待公司確認。"
    ]
  ],
  "line-6e04c51d08baed85bdde": [
    ["術語待核對。大發山廠毛利段落逐字稿寫作「MACC」，Excel 摘要列為 MLCC，會中另有清楚說到 MLCC 毛利低於公司平均的段落。薄膜電容在 Excel 摘要的對應逐字稿寫作「FIM／骨膜電容」。2026 年產線段落另出現「NPG」「MRC」「Tentron」「AMO」，擴產門檻問答中出現「Pluggable（可插拔式光模組）sal」，其產品或設備指涉均待核對，相關段落可確認的是 AI 相關加線方向與稼動率評估門檻。","公司表示 MLCC 毛利率低於公司平均，並提及薄膜電容。2026 年新增產線以 AI 需求為主要方向，擴產須評估稼動率；個別設備及產品範圍尚未確認。"],
    [
      "Excel 摘要將高於公司平均的品項列為電感類，該段逐字稿轉寫為「深層」，術語待核對。",
      "電感類毛利率高於公司平均。"
    ],
    [
      "Excel 摘要列前三季累計銷售金額年增 52%，逐字稿該處寫作「EURCC」，術語待核對。",
      "另提及前三季累計銷售金額年增 52%，適用產品範圍尚未確認。"
    ],
    [
      "Excel 摘要另將調價較溫和的類別列為 MLCC 與其他電容，逐字稿在前者寫作「ERMOCC」，術語待核對。",
      "MLCC 與其他電容的調價幅度相對溫和。"
    ],
    [
      "Excel 摘要寫作 BB Ratio，逐字稿同段另出現 BP Ratio，術語待核對，具體比率也待確認。",
      "訂單出貨比（B/B Ratio）的具體比率尚未確認。"
    ],
    [
      "Excel 摘要將兩類產品列為鉭電容與 MLCC，逐字稿原詞為「彈電流」與「氮融資產」，術語待核對。",
      "新增產能主要集中於鉭電容與 MLCC。"
    ],
    [
      "Excel 將「MFCC」整理為 MLCC，逐字稿末段另有「M2CC」，術語待核對。",
      ""
    ]
  ],
  "line-6bf6878e8afcf5fb5a05": [
    [
      "「POTO」術語待核對。",
      "該產品分類尚未確認。"
    ],
    [
      "問答另出現「AI device 跟 server 持平」的轉寫，其中「AI device」術語待核對，涵蓋範圍及與整體智慧裝置展望的關係待確認。",
      "另一項裝置業務與伺服器的比較範圍尚未確認。"
    ],
    [
      "日本案的客戶名與機型均有轉寫差異，術語待核對。",
      "日本案的客戶名稱與機型尚未確認。"
    ],
    [
      "逐字稿在同一段審批討論另出現「EIS」，術語待核對。",
      ""
    ],
    [
      "逐字稿中的雲瑞英文名稱出現「Fish and Nye」及「Uray」，術語待核對。",
      ""
    ],
    [
      "2027 年預期 AMD 新品增加，NVIDIA 也有新平台，逐字稿將名稱記為「Ruby」，術語待核對。Excel 展望欄將 ASIC 機會連結至 CSP 客戶導入，逐字稿同處記為「CST」，術語待核對。",
      "2027 年預期 AMD 新品增加，NVIDIA 也有新平台；ASIC 機會則來自 CSP 客戶導入。"
    ],
    [
      "逐字稿分別記為「Santec」及「CBN」，術語待核對。",
      "相關名稱尚未確認。"
    ],
    [
      "公司點名 CPU、IC、PCB 供應偏緊，另有一項料件轉寫為「Vamper」，術語待核對。",
      "公司點名 CPU、IC、PCB 供應偏緊，另有一項料件尚未確認。"
    ]
  ],
  "line-554871f342edf6b75a16": [
    [
      "Excel K 欄將債券代號記為「CB2、CB3」，逐字稿作「CP2、CP3」，術語待核對。",
      "涉及第二、第三次可轉換公司債。"
    ],
    [
      "AI 基礎設施段落以「SCAN OUT」帶出橫向擴展與高密度光纖部署，術語待核對。",
      "AI 基礎設施的橫向擴展（Scale-out）帶動高密度光纖部署。"
    ],
    [
      "管理層提到中國降價競爭、需求與消費習慣改變，以及既有業務「MTDH」，術語待核對。",
      "管理層提到中國降價競爭、需求及消費習慣改變，影響既有光主動元件業務。"
    ],
    [
      "這些用詞均屬術語待核對，各段所指的產品及彼此關係仍待確認。",
      "具體產品及彼此關係尚未確認。"
    ],
    [
      "寬頻項下，管理層提及光纖到府用的雙向光連接與收發元件，逐字稿記作「F-TTH」，術語待核對。",
      "寬頻項下，管理層提及光纖到府（FTTH）用的雙向光連接與收發元件。"
    ],
    [
      "生醫段落提到 PCR 儀器用光學元件，並先後出現「OCD」與「OCT」，術語待核對。",
      "生醫應用包括 PCR 儀器及 OCT 相關光學元件。"
    ]
  ],
  "line-3899e30d51f690d65182": [
    [
      "先進封裝相關業務第三季季增 57%，逐字稿提到用於「Cohorts」與 3D IC 的需求增加，Excel I 欄將前者記為 CoWoS，術語待核對。",
      "先進封裝相關業務第三季季增 57%，主要受 CoWoS 與 3D IC 需求增加帶動。"
    ],
    [
      "逐字稿前段一度出現「1.4萬難民」，同段稍後明寫「1.4奈米」。",
      ""
    ],
    [
      "Excel N 欄將新規格導入記為 HBM4，逐字稿則分別出現「HPS4」「HPS4e」「HPS3」，術語待核對。",
      "HBM4 導入新的鑽石碟規格，其他世代的具體對應尚未確認。"
    ],
    [
      "逐字稿將新產品記為「鑽石砂礫」，術語待核對。",
      "新產品的具體品項尚未確認。"
    ],
    [
      "該段逐字稿出現「HTML 的 Carrier Weapon」及「spatial wafer」，術語待核對。",
      "涉及特殊晶圓與載具應用，具體規格尚未確認。"
    ],
    [
      "會中提到 ABF 客戶使用的精密工具，逐字稿記為「ADLC」與「bounding tool」，術語待核對。",
      "會中提及 ABF 客戶使用的精密工具，具體規格尚未確認。"
    ]
  ],
  "line-c0aa8b1476847f314c13": [
    [
      "另有一筆8.24億元的損益金額，季增接近12%、年增約160%，逐字稿科目為「營業貿易」，資料欄P研判為營業毛利，術語待核對。",
      "另有一筆8.24億元的損益金額，季增接近12%、年增約160%，可能為營業毛利，科目尚未確認。"
    ],
    [
      "供電術語待核對。",
      ""
    ],
    [
      "資料欄N使用「800V HVDC」，逐字稿兩處分別記為「800V UDC HEDC」和「800伏的HDDC」；模組則分別記為「EPU」及會中稱為電源備援模組的「DBU」，另有接近晶片供電段的「VPD」。目前可確認的是管理層描述的應用範圍，各縮寫的正式名稱及對應環節仍待回聽。",
      "公司布局800V HVDC、電源模組、備援供電及晶片端供電等應用；各模組的具體規格及對應環節尚未確認。"
    ],
    [
      "工控部分，展望段將放量新品記為「BP」，應用介紹另記「DP」，兩處術語待核對。",
      "工控放量新品的具體型號尚未確認。"
    ],
    [
      "管理層稱主要客戶合計占營收逾七成，並提及「ITA」與「OSA」約占55%及45%，分類術語待核對。",
      "主要客戶合計占營收逾七成；另提及約55%及45%的分類比例，分類口徑尚未確認。"
    ],
    [
      "轉寫將可能改用沖壓的品項記為「10顆」，資料欄M另附「整排」，原產品或製程名稱術語待核對。",
      "部分AI產品可能改用沖壓製程，具體品項尚未確認。"
    ],
    [
      "問答分別出現「Head／head」與「Header／header」，術語待核對。",
      "具體零件名稱尚未確認。"
    ],
    [
      "認證段另有「APL」及「核工商」等轉寫，提問亦出現「NTI」與「PI」，術語待核對，相關品項的出貨先後仍待確認。",
      "相關品項的認證及出貨先後尚未確認。"
    ],
    [
      "會中分別記有「Inferno Ring」與「Stiefer Ring」，正式品項及設備用途術語待核對。",
      "相關環形零件的正式品項及設備用途尚未確認。"
    ],
    [
      "逐字稿在折舊段落夾有「Cold Plate（水冷板）」字樣，術語待核對。",
      "水冷板是否納入該折舊口徑尚未確認。"
    ],
    [
      "會中提問明確提到異形材，供應對策另涉及轉寫為「食科材」的材料，術語待核對。",
      "會中提問涉及異形材，其他供應對策所用材料尚未確認。"
    ]
  ],
  "line-8e45056449ca2f0bc176": [
    [
      "逐字稿作「Signature Candence IP」，術語待核對。",
      "相關 IP 廠商及產品的具體對應尚未確認。"
    ],
    [
      "逐字稿兩處作「新華」，術語待核對。",
      "相關公司名稱尚未確認。"
    ],
    [
      "來源摘要將這段解讀為PUF目前只有授權金，尚無權利金，其中「措權金」及「PUMP」均屬術語待核對。",
      "發言內容顯示，PUF目前主要取得授權金，尚未開始收取權利金。"
    ],
    [
      "術語待核對涵蓋晶片指紋相關段落的「帕」、「Path」、「POP」、「PUMP」及「PUC」。來源摘要以PUF概括晶片指紋主題，逐字稿各詞仍缺逐處確認。",
      "晶片指紋技術以PUF為主要討論方向。"
    ],
    [
      "逐字稿後段另有「HPS最稀缺」，術語待核對；在台積電客戶討論中提及的HBM4也僅為附帶量產條件的推想，未給時程。",
      "發言人談及HBM供應稀缺；HBM4與台積電客戶相關的說法屬附帶量產條件的推想，未給時程。"
    ],
    [
      "ASIC段落同時出現「AC」、「EA2」、「Synapse Cadence」與「ASIC」，其中前三者術語待核對。",
      "ASIC趨勢亦涉及Synopsys、Cadence等IP及EDA業者，個別業者的具體角色尚未確認。"
    ]
  ],
  "line-4134cad8786494695f4b": [
    [
      "營收組合段落的提問被轉寫為「GPU 跟 ASP」，另有「A4」一詞，均屬術語待核對。",
      "營收組合主要比較 GPU 與 ASIC。"
    ],
    [
      "資料表摘要將同期比較整理為相當或更低，但逐字稿同段另出現「DLT」，術語待核對，因此尚難確認同期比較是否指 CCC 或存貨天數（DIO）。",
      "同期比較為相當或更低，但指標究竟為現金轉換週期（CCC）或存貨天數（DIO）尚未確認。"
    ],
    [
      "另有「HIDA」及「DP」等術語待核對，同段百分比的產品範圍無法確認。",
      "同段百分比所涵蓋的產品範圍尚未確認。"
    ],
    [
      "該段原轉寫另有「ASR」、「ASX」、「ASX器」及「電子鍵」，均屬術語待核對，具體品項尚未確認。",
      "合作涉及AI基礎設施相關零組件，具體品項尚未確認。"
    ],
    [
      "逐字稿中的法國專案名稱「Spargate」及方案原詞「AC」均屬術語待核對。",
      "法國專案的正式名稱與方案內容尚未確認。"
    ]
  ],
  "line-04f35a03cc6ffbbf6097": [
    [
      "逐字稿將集團名稱轉為「Pivotal Power」及「PP 集團」，結構化資料形容為「力成類封測集團」，客戶名稱及稱呼對應均屬術語待核對。",
      "主要客戶包括封測集團，具體集團名稱尚未確認。"
    ],
    [
      "管理層看好 AI 與新一代 ASIC 推升探針卡需求，並將記憶體列為可能帶動下一波需求的應用，相關卡種在逐字稿中轉為「Service Memory」及「Virtual」，術語待核對。",
      "管理層看好 AI 與新一代 ASIC 推升探針卡需求，記憶體亦可能帶動下一波需求，具體卡種尚未確認。"
    ],
    [
      "實際應用段落轉寫為「EVF栽培」，術語待核對，合作設備對應的載板製程仍待確認。",
      "合作設備對應的載板製程尚未確認。"
    ],
    [
      "問答段將材料包名稱轉為「POCAR的material keys」，並提到「SWAMI的卡」及「ProCompatibility」，相關名稱和零件對應屬術語待核對。",
      "相關探針卡材料包及零件的具體規格尚未確認。"
    ],
    [
      "上述異寫及其對應均屬術語待核對。",
      ""
    ],
    [
      "結構化資料將 TGV 玻璃基板的目標應用列為 AI、HPC 與高速傳輸，逐字稿另有「NAS」及「高速傳輸」的表述，其中「NAS」屬術語待核對。",
      "TGV 玻璃基板的目標應用包括 AI、HPC 與高速傳輸。"
    ],
    [
      "各縮寫所指的階段均屬術語待核對。",
      "各驗證階段的具體定義尚未確認。"
    ],
    [
      "玻璃產品相關段落另有「TGP」「PGB」「GGB」「TG-1」等轉寫，與「TGV」的術語對應待核對。",
      "玻璃產品以 TGV 技術為主要討論方向。"
    ],
    [
      "臺中廠的廠名在逐字稿另有「中山廠」，產能段也出現「PVV」及「DGE」，均屬術語待核對。",
      "相關廠區名稱及產能分類尚未確認。"
    ]
  ],
  "line-03f6d5a531f5788c947f": [
    [
      "欄位摘要將網通列入占比下滑的應用，逐字稿同一段轉寫為「NP 相關」，術語待核對。",
      "網通為占比下滑的應用之一。"
    ],
    [
      "模組在欄位摘要寫為「IP Core 模組」，逐字稿則為「IP Code Module」，術語待核對。",
      "相關模組的具體規格尚未確認。"
    ],
    [
      "提問另列「U56M／325M」，型號原詞保留，術語待核對。",
      "提問涉及其他產品型號，具體規格尚未確認。"
    ],
    [
      "欄位摘要辨識為 SiTime 矽基 MEMS，逐字稿有「賽泰」「塞探」及「MAS」「METS」等異寫，術語待核對。",
      "相關競爭者為 SiTime，技術路線為矽基 MEMS。"
    ],
    [
      "該段廠名分別轉寫為「SALP」與「SAP」，術語待核對。",
      "該廠區的正式名稱尚未確認。"
    ]
  ],
  "line-4f2d710b90eda90682ca": [
    [
      "談到 2.5D 路線時，講者提及四種開發中的做法，逐字稿同段出現 CoWoS、「Covos」及「SOW 的 SOP」，另有「System Wave」「System Nano」等字樣。資料欄將其中一段整理為 SoW/SOP 系統級晶圓，術語待核對，四種做法的完整名單及歸屬仍無法確認。",
      "講者提及四種開發中的 2.5D 封裝路線，包括 CoWoS 與系統級整合方向，完整名單及歸屬尚未確認。"
    ],
    [
      "講者明確將轉寫為「Corpus」的項目列入紅色，理由是客戶已下單。資料欄暫辨讀為 CoPoS，術語待核對。",
      "依講者說法，CoPoS 可能屬最高優先級，理由是客戶已下單；產品對應仍待確認。"
    ],
    [
      "客戶已下單是講者將「Corpus」列為紅色的理由。同段逐字稿出現「NVIDIA、IMDb」，資料欄將需求方整理為 NVIDIA／AMD。第二個名稱術語待核對，片段也未交代各客戶的訂單歸屬、數量或交貨安排。",
      "講者提到客戶已下單，需求方包括 NVIDIA，另一客戶身分尚未確認。各客戶訂單歸屬、數量及交貨安排均未披露。"
    ],
    [
      "逐字稿中用來描述 X 與接合方式的「Stream」「韓域邦尼」術語待核對。",
      "具體接合方式尚未確認。"
    ],
    [
      "講者接著稱產能正快速擴張，並表示逐字稿所記的「高出率」逐年改善、約為 90%，高於「科威斯」。資料欄依上下文將其校讀為 SoIC 良率，並將比較對象校讀為 CoWoS。",
      "講者稱產能正快速擴張，SoIC 良率逐年改善、約為 90%，並認為高於 CoWoS。"
    ],
    [
      "I/O 方案。逐字稿先記「IO2 solution」「C光子」，接著以「CPU」描述急迫項目，資料欄則整理為 CPO 矽光子。這段的 CPU／CPO 術語待核對。後段另有一處 CPU 出現在 Mac 產品脈絡，應按各段語境理解。",
      "I/O 方案。講者認為矽光子相關 I/O 技術的開發較為急迫，具體 CPO 方案仍待確認。"
    ],
    [
      "逐字稿將待替換項目記為「D-Spring」，術語待核對。",
      "待替換材料的具體品項尚未確認。"
    ],
    [
      "逐字稿記為「EDC」「E-TRAINED CAPACITIES」及「IDR」「Integrated Portage Regulator」，資料欄整理為 eDC、IVR。縮寫、全名與元件規格均屬術語待核對。",
      "相關方向可能涉及電容及整合式電壓調節器，具體元件規格尚未確認。"
    ],
    [
      "錄音未量化兩者規模，iPhone 與 Mac 段落的「WMCN」及「SoC 和MH」術語待核對。",
      "未量化兩類需求規模，iPhone 與 Mac 的具體產品規格尚未確認。"
    ],
    [
      "逐字稿在開場把題目記為「Grease Substrate」，後段出現「Glass Subtrade」及「Ceramic Subtrade」，資料欄整理為玻璃與陶瓷基板，術語待核對。",
      ""
    ],
    [
      "資料欄將技術段落整理為玻璃載板做法與 300 毫米圓形晶圓的比較，逐字稿則交錯出現「COBOS」「COBAS」「WAVE」，並將「玻璃載板」與「300 毫米的圓」接續轉寫，術語待核對。",
      "技術討論涉及玻璃載板與 300 毫米圓形晶圓的比較，具體製程對應尚未確認。"
    ]
  ],
  "line-4c87f5c1406ee969200a": [
    [
      "資料摘要另列2027年第3季前的節點，逐字稿為「CoWoS Enforcer」「22前Q3」，術語待核對，節點內容未定。",
      "另有2027年第3季前的節點，具體內容尚未確認。"
    ],
    [
      "資料摘要如此整理，逐字稿尺寸為「515乘5」，另有「PDI」轉寫，術語待核對。",
      "尺寸仍待正式資料確認。"
    ],
    [
      "逐字稿在晶片貼裝段明列GPU、CPU與HBM，擴廠段也出現「CPU」，後一處指涉不同且語境不清，術語待核對。",
      "晶片貼裝涉及GPU、CPU與HBM，擴廠的具體產品範圍尚未確認。"
    ],
    [
      "同一段錄音對玻璃元件的用詞有歧義。資料摘要將專家對台積電CoWoS AI應用的保留看法寫成「玻璃芯載板」，逐字稿則先以「Glass Subtrain」描述CoPoS第二階段換芯材，隨後以「Galaxy Interposer」談CoWoS AI案，理由是尺寸過大時布線與良率難以達成。兩個原詞均屬術語待核對，後段說法的適用範圍仍有待釐清。",
      "專家對玻璃材料用於台積電CoWoS AI應用持保留看法，原因是尺寸過大時布線及良率面臨挑戰；該限制究竟適用玻璃芯載板或玻璃中介層，尚未確認。"
    ],
    [
      "原文對追平成本所需的門檻轉寫為「957」，術語待核對，無法確定為哪道製程或哪個百分比。",
      "追平成本所需的製程良率門檻尚未確認。"
    ],
    [
      "逐字稿後段另有「HPMS」，術語待核對。",
      ""
    ],
    [
      "「UMTC」「星星」出現在逐字稿，摘要提及可能指欣興等載板廠，術語待核對。",
      "相關載板供應商尚未確認。"
    ],
    [
      "會中對局部矽互連晶片提及「UMC」，載板分工則出現「UMTC」「EBITDA」，另一橋接晶片段出現「EDC」「PSNC」，後兩組術語待核對。",
      "會中提及聯電（UMC）與局部矽互連晶片，載板及橋接晶片的具體供應商分工尚未確認。"
    ],
    [
      "「Gasel」「Precio Oven」「一門」為原轉寫，術語待核對。",
      "相關材料及設備供應商尚未確認。"
    ],
    [
      "另一做法是於背面貼合聚合物以拉平面板，逐字稿稱「Balanced Feed」，術語待核對。",
      "另一做法是於背面貼合聚合物以拉平面板。"
    ],
    [
      "他提及約310毫米的構想，供應商名稱轉寫為「King-Schultz」，術語待核對。",
      "他提及約310毫米的構想，供應商名稱尚未確認。"
    ],
    [
      "逐字稿在該時點之前依序出現「SysTial WAVE」「HBMI」與「Syscom Panel」，另有「SysOnPanel」「SOP」「ENI-V-Lite」「NIP」等用詞，術語待核對。",
      "相關方向涵蓋系統級晶圓與面板整合，具體產品名稱及量產排序尚未確認。"
    ],
    [
      "常見沙漏孔的孔徑約20至100微米，逐字稿單位為「麥克風」，資料摘要按孔徑語境校為微米。",
      "常見沙漏孔的孔徑約20至100微米。"
    ],
    [
      "摘要列雷射業者LPKF、Disco、泰碩、東捷。逐字稿為「PKF」「泰設」等，術語待核對。濕蝕刻提及「LAN」「Lennar」與ACM，前兩個名稱術語待核對。",
      "雷射設備相關業者包括LPKF、Disco、泰碩與東捷；濕蝕刻提及ACM，其他供應商名稱尚未確認。"
    ],
    [
      "逐字稿列「RAN」「AMET」「PRIME」及ACM試作，前三個名稱術語待核對。",
      "提及ACM試作，其他設備供應商尚未確認。"
    ],
    [
      "資料摘要稱蔚華科（3055），逐字稿為「衛華科」，術語待核對。",
      "會中提及蔚華科（3055）。"
    ],
    [
      "逐字稿稱參與者為「創新服務」，另有「京城」及驗證方「波抗」等轉寫，術語待核對。",
      "會中提及創新服務參與，其他參與者與驗證方名稱尚未確認。"
    ],
    [
      "摘要記載台積電用料有NEG或AGC之說，逐字稿則見「NG」及互有歧義的說法，術語待核對，實際採用廠商未明。",
      "台積電實際採用的玻璃材料供應商尚未確認，NEG與AGC皆為討論中的可能對象。"
    ],
    [
      "台積電方案逐字稿有「ENOLAX全創」「Ninolas」「UMDC」「UMTC」等轉寫，另提及南亞。Intel方案則稱「EBITDA」與「UMTC」共同投入。上述不一致名稱術語待核對，個別公司的分工與採購狀態仍缺少驗證。",
      "台積電及Intel方案均涉及跨廠分工；會中提及南亞，但其他參與者、個別公司分工與採購狀態尚未確認。"
    ]
  ]
};
  if(reportId!=='line-e8242f41cb106552f7d7'&&!archiveEdits[reportId])return content;
  const edits=archiveEdits[reportId]||[
    ['本篇依 2026 年 11 月 27 日業務提供的會議錄音 AI 逐字稿、附帶雙模型回聽轉寫及 Excel 摘要整理。逐字稿未經人工核校，開場公司名稱轉寫與會議標題有出入，公司識別採 Excel 公司欄與會議標題。文中以會議時間戳標示關鍵說法，並保留影響判讀的轉寫差異。','本篇整理 2026 年 11 月 27 日會議的營運與技術展望。'],
    ['該段主逐字稿寫作「Effy」與「Geraluby」，雙模型回聽的 large-v3 辨識出第一項為「ASIC」，large-v2 寫作「Ethi」，兩個模型都未辨清第二項。ASIC 第四季開始出貨另有開場說法支持，第二項名稱及這些轉寫的對應關係均為術語待核對。','ASIC 產品於第四季開始出貨，另一項產品名稱尚未確認。'],
    ['該段將終端客戶轉寫為「CST」，其他段落明確使用「CSP」，「CST」術語待核對。','終端客戶以大型 CSP 為主。'],
    ['主逐字稿在垂直供電段落分別寫作「VVV」「VPD」及「VPC」，雙模型回聽在開場技術段落另有「B·B」，晶片背面元件也出現「BTT」與「BTE」兩種轉寫。上述不同字樣均為術語待核對，設計方向依會中明說的垂直供電與 HBM 堆疊脈絡整理。',''],
    ['與逐字稿所稱的「PDP」無絕對關聯。Excel 摘要懷疑該詞指「TDP」，術語待核對。','與熱設計功耗（TDP）並非絕對相關。'],
    ['主逐字稿將無風扇架構寫作「VanVis」、接觸層寫作「TEAM」，英文名稱均為術語待核對。',''],
    ['逐字稿另寫作「ZQ-D」，正式名稱及個別平台的採用範圍仍待確認。','快接頭的正式規格及個別平台採用範圍仍待確認。'],
    ['幣別轉寫為「財幣」，術語待核對。','幣別尚未確認。'],
    ['省名轉寫為「新安省」，術語待核對。','新址所在省份尚未確認。'],
    ['逐字稿所稱的「機箱」','機箱'],
    ['Excel 摘要另列「機殼／Rack」作可能解讀，術語待核對。','具體產品範圍尚未確認。'],
    ['2027 年第三季可能看到基本的「Romance」。Excel 展望欄將該詞解讀為 run rate，術語待核對，會中也未量化其水準。','2027 年第三季可能看到初步出貨規模（run rate），但未量化其水準。'],
    ['同段提到另一項出貨略有延誤，主逐字稿寫作「Ruby」，Excel 展望欄寫作「Rubin」，術語待核對。','另提及 Rubin 相關產品出貨略有延誤，具體品項尚未確認。'],
    ['逐字稿明示為假設情境，附帶 AI 解讀報告則把該段列入「事實」類別。','屬於假設情境，並非實際客戶預算。'],
    ['投資人詢問 ASIC 與逐字稿所稱「CQ」的毛利率差異，「CQ」術語待核對。','投資人詢問 ASIC 與另一產品的毛利率差異，該比較對象尚未確認。'],
    ['逐字稿將影響幅度寫作「一到兩個 SET」，Excel 展望欄懷疑單位為百分點，術語待核對。','影響幅度可能約一至兩個百分點，單位尚未確認。'],
    ['區域政策問答中，Excel 產業欄記為東南亞「新規」，逐字稿交替出現「中南亞」與「東南亞」，具體政策及區域用語待核對。','區域政策變動可能影響客戶布局，具體政策及適用區域尚未確認。'],
    ['冷卻液在主逐字稿轉寫為「PGO」，Excel 產業欄寫作「PG 系」，術語待核對。','冷卻液以 PG 系為主，具體配方尚未確認。'],
    ['依 Excel 營收欄對問答的整理，機器人相關業務目前占營收不到 1%，逐字稿在比例前的母數語句轉寫不清。','機器人相關業務目前占營收不到 1%，具體統計口徑仍待確認。']
  ];
  function visit(v){
    if(typeof v==='string')return edits.reduce((t,[a,b])=>t.split(a).join(b),v);
    if(Array.isArray(v))return v.map(visit);
    if(v&&typeof v==='object')return Object.fromEntries(Object.entries(v).map(([k,x])=>[k,visit(x)]));
    return v;
  }
  return visit(content);
}
function renderAiDirect(entry, reportId=''){
  const ai=cleanResearchDisplay(correctMeetingArticle(entry?.content,String(reportId)));
  // Exact report-ID source discrepancy; preserve original Excel and cached AI.
  const terminologyNote=String(reportId)==='line-ce9ff786e7a4de5b68a4'
    ? '<p class="rm-ai-paragraph" style="border-left:3px solid #b7791f;padding-left:12px"><strong>術語待核對：</strong>11/25 華南 memo（11/26 入庫）原文寫 NPU 可能先於 CPU；11/19 富邦 memo 原文則明確寫 scale-up 端預期 3Q27–4Q27 放量，NPO 先於 CPO。兩組縮寫意義不同，尚無法確認是否指同一產品。不得將華南的 NPU／CPU 順序視為 NPO／CPO 已獲確認的出貨順序。</p>' : '';
  const reviewText=value=>String(reportId)==='line-ce9ff786e7a4de5b68a4' && typeof value==='string'
    ? value.replace(/NPU\s*可能(?:早於|先於)\s*CPU/g,'華南 memo 原文稱 NPU 可能先於 CPU（術語待核對）') : value;
  if(!ai || typeof ai!=='object')return '';
  const blocks=Array.isArray(ai.blocks)?ai.blocks:null;
  if(blocks){
    const html=blocks.map(b=>{
      if(!b||typeof b!=='object')return '';
      if(b.type==='heading')return `<h3 class="rm-ai-heading">${highlight(b.text||'')}</h3>`;
      if(b.type==='paragraph')return `<p class="rm-ai-paragraph">${highlight(reviewText(b.text||''))}</p>`;
      if(b.type==='quote')return `<blockquote class="rm-ai-quote">${highlight(b.text||'')}</blockquote>`;
      if(b.type==='bullets')return `<ul class="rm-ai-list">${(Array.isArray(b.items)?b.items:[]).map((t,i)=>`<li>${researchPoint(reviewText(t),i)}</li>`).join('')}</ul>`;
      if(b.type==='chart'){
        const type=b.chart_type||'bar';
        const id='rm-chart-'+(window.__rmChartSerial=(window.__rmChartSerial||0)+1);
        const payload={...b,type,items:b.kpi_items||b.items,headers:b.columns||b.headers,rows:type==='heatmap'?(b.heatmap_rows||b.rows):b.rows};
        (window.__rmPendingCharts ||= new Map()).set(id,payload);
        return `<div class="rm-shared-chart" data-rm-chart-id="${id}"></div>`;
      }
      if(b.type==='table'){
        const cols=Array.isArray(b.columns)?b.columns:[];
        const rows=Array.isArray(b.rows)?b.rows:[];
        return `<figure class="rm-ai-table" data-cols="${cols.length}">${b.text||b.title?`<figcaption class="rm-ai-table-title">${esc(b.text||b.title)}</figcaption>`:''}<div class="rm-ai-table-hint">表格可左右滑動查看完整欄位 ↔</div><div class="rm-table-scroll" role="region" aria-label="${esc(b.text||b.title||'研究數據表格')}" tabindex="0"><table><thead><tr>${cols.map(c=>`<th scope="col">${esc(c)}</th>`).join('')}</tr></thead><tbody>${rows.map(row=>`<tr>${(Array.isArray(row)?row:[]).map(c=>`<td>${esc(c)}</td>`).join('')}</tr>`).join('')}</tbody></table></div>${b.note?`<small class="rm-ai-table-note">${esc(b.note)}</small>`:''}</figure>`;
      }
      return '';
    }).join('');
    return html?section('AI 完整研究整理',terminologyNote+html):'';
  }
  // Old AI schema has no authored full article. Never synthesize tables or
  // invent an article from old extracted facts; wait for the user's paid rerun.
  const overview=Array.isArray(ai.summary)?ai.summary:(ai.summary?[ai.summary]:[]);
  return section('AI 研究摘要（等待新版全文）',
    overview.map(x=>`<p class="rm-ai-paragraph">${esc(x)}</p>`).join('')+
    '<p class="rm-ai-paragraph">此篇尚未產生新版 AI 全文與自主設計圖表；請執行指定重跑。</p>');
}
// US LINE call memos are intentionally not sent to paid AI. The source fields
// are grouped by Python at sync-time; the browser only displays saved text.
function renderPythonResearch(r) {
  const saved = r.python_research;
  const sections = Array.isArray(saved?.sections) ? saved.sections : [];
  if (!sections.length) {
    const original = rawTexts(r);
    if (!original.length && !clean(r.story)) return '';
    const blocks = [];
    if (clean(r.story)) blocks.push(section('研究重點', `<div class="rm-original-text">${highlight(readableProse(r.story,r))}</div>`));
    original.forEach((value,i) => blocks.push(section(original.length>1?`研究原文 ${i+1}`:'研究原文',`<div class="rm-original-text">${highlight(readableProse(value,r))}</div>`)));
    return section('美股研究整理（原文整理，非 AI）', blocks.join(''));
  }
  return section('美股研究整理（Python，非 AI）', sections.map(entry =>
    `<div class="rm-python-section"><h4>${esc(entry.title||'研究內容')}</h4><div class="rm-original-text">${highlight(readableProse(entry.text||'',r))}</div></div>`
  ).join(''));
}
function detail(r,m,direct={}) {
  const info=`<div class="rm-info">${esc(r.date||m.date)} · ${esc(r.source||m.source)} · ${esc(r.original_type||m.original_type||'')}</div>`;
  const raw=rawTexts(r);
  // 20261110-AI-SHARD-FALLBACK-V1
  // The sync job stores the actual AI-authored article in each immutable shard.
  // A missing/stale/oversized global render JSON must not hide this paid article.
  // Never invent or rewrite research content: render only a saved AI result.
  const directHtml=renderAiDirect(direct[r.id],r.id);
  const shardHtml=(r.ai_research && typeof r.ai_research==='object')
    ? renderAiDirect({content:r.ai_research},r.id) : '';
  const modelHtml=(marketOf(r)==='US' && r.source_kind==='line') ? renderPythonResearch(r) : (shardHtml || directHtml);
  const missing=section('AI 研究整理',`<p class="rm-ai-paragraph">${m.ai_processed?'AI 全文資料暫時無法載入，請重新整理頁面。':'這篇尚未完成 AI 解析；可查看下方 Excel 原文。'}</p>`);
  const original=raw.length?`<details class="rm-source-details"><summary>查看 Excel 研究原文</summary>${raw.map((t,i)=>section(raw.length>1?`原文 ${i+1}`:'研究原文',`<div class="rm-original-text">${highlight(readableProse(t,r))}</div>`)).join('')}</details>`:'';
  return info+(modelHtml||(marketOf(r)==='US' ? section('美股研究整理','<p class="rm-ai-paragraph">目前尚無可整理的原始研究內容。</p>') : missing))+original;
}
// Reuse the reader's saved article renderer. No additional AI parsing or PDF downloads.
function attachReportSpeech(card,m){
 if(!window.ReportSpeech)return;
 window.ReportSpeech.attach(card,{id:'research:'+String(m.id),title:heading(m)||'研究報告',load:async()=>{
   const tts=window.ReportSpeech;
   if(m._liveBroker){
     const b=m._liveBroker;
     if(b.validation_status==='needs_review')throw Error('這篇尚待來源核對，請先確認原始報告。');
     const summary=tts.textFromDOM(card.querySelector('.report-summary'));
     const full=[summary,tts.textFromDOM(card.querySelector('.report-details-body'))].filter(Boolean).join('。\n');
     if(!full)throw Error('這篇尚無可朗讀的解析內容。');
     return {intro:[heading(m),b.broker,b.date?'報告日期 '+b.date:'報告日期未確認'].filter(Boolean).join('，'),full,summary};
   }
   let r=null,html='';
   try{r=(await shard(m.file)).find(x=>String(x.id)===String(m.id));}catch(error){console.warn('[speech] source shard unavailable',m.id);}
   if(r?.ai_research)html=renderAiDirect({content:r.ai_research},r.id);
   if(!html){const direct=await loadAiDirect();html=renderAiDirect(direct[String(m.id)],m.id);}
   const full=tts.textFromHTML(html);
   if(!full)throw Error('這篇尚無可朗讀的解析全文，請先完成解析或稍後重試。');
   const meeting=r?.meeting_date||m.meeting_date;
   const isMeeting=classify(m)==='法說／訪談';
   const intro=[heading(m),m.source,
     isMeeting?(meeting?'法說／訪談日期 '+meeting:'法說／訪談日期未確認'):'',
     (m.date?'資料日期 '+m.date:'資料日期未確認')].filter(Boolean).join('，');
   const summary=tts.clean(readableText(matchedSummary(m),m));
   return {intro,full,summary};
 }});
}

async function openReader(m) {
  reader.dataset.reportId=String(m.id);
  const token=++readerSerial;scrollY=window.scrollY;reader.hidden=false;document.body.classList.add('rm-reader-open');reader.scrollTop=0;
  reader.querySelector('#rmReaderTitle').textContent=heading(m)||'研究報告';
  const body=reader.querySelector('#rmReaderContent');body.textContent='載入研究內容中…';
  // AI results and original Excel text are independent. A broken shard must not
  // hide an already-completed AI article or charge for another API request.
  const [aiResult, shardResult] = await Promise.allSettled([loadAiDirect(), shard(m.file)]);
  if(token!==readerSerial||reader.hidden)return;
  const direct=aiResult.status==='fulfilled'?aiResult.value:{};
  const items=shardResult.status==='fulfilled'?shardResult.value:[];
  const r=items.find(x=>String(x.id)===String(m.id));
  if(aiResult.status==='rejected')console.warn('[research reader] AI render unavailable',aiResult.reason);
  if(shardResult.status==='rejected')console.warn('[research reader] source shard unavailable',m.id,m.file,shardResult.reason);
  try {
    if(r){
      body.innerHTML=detail(r,m,direct);
    }else{
      const aiHtml=renderAiDirect(direct[String(m.id)],m.id);
      const info=`<div class="rm-info">${esc(m.date)} · ${esc(m.source)} · ${esc(m.original_type||'')}</div>`;
      const fallback=section('原始研究資料暫時無法載入',
        `<p class="rm-ai-paragraph">${shardResult.status==='rejected'?'原始資料讀取失敗':'原始資料中找不到這篇報告'}；不影響已完成的 AI 內容。</p>`+
        (shardResult.status==='rejected'?`<p class="rm-ai-paragraph">${esc(shardResult.reason?.message||'')}</p>`:''));
      body.innerHTML=info+(aiHtml||section('AI 研究整理','<p class="rm-ai-paragraph">目前沒有可顯示的 AI 完整研究文章。</p>'))+fallback;
    }
  }catch(e){
    console.error('[research reader] rendering failed',m.id,e);
    const aiHtml=renderAiDirect(direct[String(m.id)],m.id);
    body.innerHTML=(aiHtml||section('研究內容顯示失敗',`<p class="rm-ai-paragraph">${esc(e.message)}</p>`));
  }
  // Render all saved chart types through the shared report chart engine.
  body.querySelectorAll('[data-rm-chart-id]').forEach(el=>{
    const id=el.dataset.rmChartId, item=window.__rmPendingCharts?.get(id);
    try {
      if(item && window.BrokerReportCharts?.render) window.BrokerReportCharts.render(el,[item]);
      else el.textContent='圖表暫時無法載入';
    } catch(error) {
      console.warn('[research reader] chart rendering failed',id,error);
      el.textContent='圖表暫時無法顯示';
    } finally {
      window.__rmPendingCharts?.delete(id);
    }
  });
}

function closeReader(){++readerSerial;reader.hidden=true;document.body.classList.remove('rm-reader-open');window.scrollTo(0,scrollY)}
reader.querySelector('#rmClose').addEventListener('click',closeReader);
document.addEventListener('keydown',e=>{if(e.key==='Escape'&&!reader.hidden)closeReader()});
function brokerDay(raw) {
  const text=clean(raw).normalize('NFKC');
  const m=text.match(/^(\d{4})(?:[-/](\d{1,2})[-/](\d{1,2})|(\d{2})(\d{2}))(?:$|[T\s])/);
  if(m){
    const y=+m[1],month=+(m[2]||m[4]),day=+(m[3]||m[5]);
    const d=new Date(Date.UTC(y,month-1,day));
    if(d.getUTCFullYear()===y && d.getUTCMonth()===month-1 && d.getUTCDate()===day)
      return `${y}-${String(month).padStart(2,'0')}-${String(day).padStart(2,'0')}`;
  }
  const month=text.match(/^(\d{4})[-/](\d{1,2})$/);
  if(month && +month[2]>=1 && +month[2]<=12) return `${month[1]}-${month[2].padStart(2,'0')}`;
  return '日期未確認';
}
function dateRank(value) {
  const d=brokerDay(value);
  return /^\d{4}-\d{2}(?:-\d{2})?$/.test(d) ? Number(d.replaceAll('-','').padEnd(8,'0')) : 0;
}
function analysisOrder(r) {
  const ai=r.source_kind==='business'?r._business?.ai:r.source_kind==='broker'?r._liveBroker:r;
  const stamp=ai?.ai_processed_at || ai?.analyzed_at || ai?.processed_at || r.ai_processed_at || '';
  const parsed=Date.parse(stamp);
  const completed=r.source_kind==='business'?!!ai:r.source_kind==='broker'?
    !!(ai && (ai.ai_processed_at || ai.ai_processed===true || (ai.validation_status!=='needs_review' && (ai.summary?.length || ai.detail)))) || r.ai_processed===true:
    r.ai_processed===true;
  return [Number(completed),Number.isFinite(parsed)?parsed:0,Number(ai?.ai_processed_sequence||r.ai_processed_sequence)||0];
}
function allReportPriority(r) {
  if (r.source_kind==='broker') return 0;
  if (reportCategory(r)==='法說／訪談') return 1;
  if (r.source_kind==='business') return analysisOrder(r)[0] ? 2 : 4;
  // Retain other industry/market research before unparsed business PDFs.
  return 3;
}
function compareReportDate(a,b) {
  const aa=analysisOrder(a),bb=analysisOrder(b);
  return dateRank(b.date)-dateRank(a.date) || bb[0]-aa[0] || bb[1]-aa[1] || bb[2]-aa[2] || String(a.id||'').localeCompare(String(b.id||''));
}
function reportDayRank(r) {
  // Weekend and T+1 grouping can put different report dates under one heading.
  // For business PDFs the group date is the filing date, even before parsing.
  return dateRank(r._business ? r._business.ai?.date : r.original_date || r.date);
}
function compareWithinDay(a,b) {
  const byDate = reportDayRank(b) - reportDayRank(a);
  if (byDate) return byDate;
  // Stable sort keeps the existing analysis order for ties within each source.
  if (category==='全部') return allReportPriority(a) - allReportPriority(b);
  if (broker()) return Number(b.source_kind==='broker') - Number(a.source_kind==='broker');
  return 0;
}
function dateLabel(day) {
  return day.replaceAll('-','/')+(/^\d{4}-\d{2}$/.test(day)?'（日期未詳）':'');
}
let companyRegistry={};
let businessMerged=false;
let businessMergeTask=null;
async function mergeBusiness(publish=true){
 if(businessMerged||!window.MergedBusinessReports)return;
 if(businessMergeTask)return businessMergeTask;
 businessMergeTask=(async()=>{
  try{
   await window.MergedBusinessReports.load();
   rows=rows.filter(r=>r.source_kind!=='business').concat(window.MergedBusinessReports.rows()).sort(compareReportDate);
   businessMerged=true;
   if(publish&&loaded){buildCompanyAliases(companyRegistry);render();drawCalendar();sync();}
  }catch(e){console.warn('Business reports unavailable',e);if(publish&&loaded)meta.textContent+='｜部分 PDF 報告載入失敗';}
 })();
 try{await businessMergeTask;}finally{businessMergeTask=null;}
}
document.addEventListener('merged-business-ready',()=>{if(loaded)void mergeBusiness();});
let researchPrefetch=null;
function loadResearchSources(){
  if(researchPrefetch && Date.now()-researchPrefetch.at<60000)return researchPrefetch.promise;
  const task=Promise.all([
      fetchJSON('./data/research_manifest.json'),
      fetchJSON('./data/research_meta.json'),
      fetchJSON('./data/reports.json').catch(e=>{console.warn('券商即時資料載入失敗',e);return null}),
      fetchJSON('./data/report_company_registry.json').catch(()=>({}))
    ]);
  researchPrefetch={at:Date.now(),promise:task};
  task.catch(()=>{if(researchPrefetch?.promise===task)researchPrefetch=null;});
  return task;
}

function showLinkedBroker(linked) {
  const card = [...cards.querySelectorAll('.rm-broker-card')].find(
    el => el.dataset.reportId === String(linked._liveBroker.id)
  );
  if (!card) return;
  const detail = card.querySelector('.report-details');
  if (detail) detail.open = true;
  card.classList.add('report-deep-highlight');
  requestAnimationFrame(() => {
    if (!card.isConnected || !card.getClientRects().length) return;
    const header = document.querySelector('body > header');
    card.style.scrollMarginTop = ((header?.offsetHeight || 0) + 12) + 'px';
    card.scrollIntoView({block:'start', behavior:'instant'});
  });
  setTimeout(() => card.classList.remove('report-deep-highlight'), 4500);
}

// Rows for one set of sources. The complete list and the preview share this,
// so the first cards do not change when the complete list arrives.
function mergeRows(idx, live) {
  let list=idx;
  // 以券商報告實際使用的 reports.json 為唯一券商清單，避免「全部」漏件。
  // 保留原索引列的順序，以免全文搜尋索引的列號失效。
  if(live && Array.isArray(live.items)) {
    list=idx.filter(r=>r.source_kind!=='broker');
    list.push(...live.items.map((b,i)=>({
      id:'live-broker-'+String(b.id||i), source_kind:'broker',market:'TW',report_type:b.report_type,
      date:window.ReportDates.group(b),original_date:b.date,company:b.name||'',ticker:b.ticker||'',
      title:b.title||b.name||'券商報告',source:b.broker||'',broker:b.broker||'',
      story:Array.isArray(b.summary)?b.summary.join(' '):String(b.summary||''),
      detail:b.detail||'',rating:b.rating||'',key_points:b.key_points||[],
      _liveBroker:b
    })));
  }
  return list.map(r=>({...r,original_date:r.original_date||r.date,date:r.source_kind==='broker'&&!r._liveBroker?window.ReportDates.group(r):brokerDay(r.date)}));
}
let previewing=false;
async function showPreview() {
  const [data, registry] = await Promise.all([
    window.siteExtra?.('reports_recent.json') ?? null,
    fetchJSON('./data/report_company_registry.json').catch(()=>({}))
  ]);
  if (data?.schema!==1 || loaded || !loading) return;
  rows=mergeRows(data.research, data.reports).concat(window.MergedBusinessReports?.preview?.(data)||[])
    .filter(r=>r.date>=data.since).sort(compareReportDate);
  companyRegistry=registry;
  buildCompanyAliases(registry);
  previewing=true;
  render();
}
// Keep what the reader already opened when the complete list replaces the preview.
function openState() {
  const open=[...cards.querySelectorAll('.rm-card')].map(card=>[card.dataset.rmKey,
    [...card.querySelectorAll('details')].map(d=>d.open)]).filter(([,list])=>list.includes(true));
  const groups=[...cards.querySelectorAll('.rm-date-group')].map(g=>[g.querySelector('.report-date-head b')?.textContent,g.open]);
  return {open,groups,top:window.scrollY};
}
function restoreOpenState(state) {
  for (const group of cards.querySelectorAll('.rm-date-group')) {
    const saved=state.groups.find(([label])=>label===group.querySelector('.report-date-head b')?.textContent);
    if (saved && saved[1]!==group.open) { group.open=saved[1]; if (group.open) group.dispatchEvent(new Event('toggle')); }
  }
  const byKey=new Map([...cards.querySelectorAll('.rm-card')].map(card=>[card.dataset.rmKey,card]));
  for (const [key,list] of state.open) {
    byKey.get(key)?.querySelectorAll('details').forEach((d,i)=>{
      if (list[i]) { d.open=true; d.dispatchEvent(new Event('toggle')); }
    });
  }
  if (root.classList.contains('active')) window.scrollTo({top:state.top,behavior:'instant'});
}

async function init(){
  if(loaded||loading)return;loading=true;
  meta.textContent='載入研究索引中…';
  try{
    const startParams=new URLSearchParams(window.location.search);
    if(!startParams.has('report')&&!startParams.has('research_id')) {
      // Reading the complete files keeps a phone busy for seconds. Draw first.
      const preview=showPreview().catch(e=>console.warn('Report preview unavailable',e));
      await Promise.race([preview,new Promise(resolve=>setTimeout(resolve,1500))]);
      if(previewing)await new Promise(resolve=>setTimeout(resolve,50));
    }
    const businessLoad=window.MergedBusinessReports?.load?.().catch(e=>console.warn('Business preload failed',e));
    const [mf,idx,live,registry]=await loadResearchSources();
    researchPrefetch=null;
    if(!Array.isArray(idx))throw Error('研究索引格式錯誤');
    // Publish the initial list only after business metadata and analysis have joined.
    await businessLoad;
    manifest=mf;indexRows=idx;
    rows=mergeRows(idx,live);
    rows.sort(compareReportDate);
    companyRegistry=registry;
    await mergeBusiness(false);
    buildCompanyAliases(companyRegistry);
    // Keep both notification formats. An old broker ID belongs to reports.json,
    // not to the research shard reader. Do not override an in-progress search.
    const params = new URLSearchParams(window.location.search);
    const linkedId = params.get('research_id');
    const brokerId = !linkedId && !query && !selectedDay && category === '全部' && params.get('report');
    const linkedBroker = brokerId && rows.find(r => r._liveBroker && String(r._liveBroker.id) === brokerId);
    const seen=previewing?openState():null;
    previewing=false;loaded=true;render(linkedBroker);if(seen)restoreOpenState(seen);drawCalendar();if(query)fullTextSearch();
    if(!businessMerged)meta.textContent+='｜業務報告尚未完整載入';
    // Homepage memo metric counts 法說會 / call memo, not all reports.
    // 首頁三項統計由 index.html 統一讀取來源資料，不在此覆寫。

    if(linkedId){
      const linked=rows.find(r=>String(r.id)===linkedId && r.source_kind!=='broker');
      if(linked) await openReader(linked);
      else meta.textContent='連結的報告尚未發布，請稍後重新整理。';
    } else if (linkedBroker) {
      showLinkedBroker(linkedBroker);
    } else if (brokerId) {
      meta.textContent += '｜暫時找不到連結的券商報告，請稍後重新整理。';
    }
  } catch (error) {
    console.warn('Research index unavailable', error);
    loaded = false;
    previewing = false;
    researchPrefetch = null;
    meta.textContent = '暫時無法取得研究報告，請稍後再試。';
    const retry = document.createElement('button');
    retry.type = 'button';
    retry.className = 'rm-chip';
    retry.textContent = '重試';
    retry.addEventListener('click', init);
    meta.appendChild(retry);
  }
  finally{loading=false}
}
function sync(){const rating=document.getElementById('twRatingsPanel');const visual=document.getElementById('brokerResearch');const active=root.classList.contains('active');const ratingOn=Boolean(rating&&!rating.hidden);const visualOn=Boolean(visual&&!visual.hidden);const brokerMode=false;panel.hidden=!active||ratingOn||visualOn;legacy.hidden=visualOn || (active&&!ratingOn?!brokerMode:Boolean(ratingOn));cards.hidden=brokerMode;panel.querySelector('.rm-search').hidden=brokerMode;panel.querySelector('.rm-date-tools').hidden=brokerMode;panel.querySelector('#rmCalendar').hidden=brokerMode || panel.querySelector('#rmCalendar').hidden;meta.hidden=brokerMode;more.hidden=brokerMode || cards.querySelectorAll('.rm-date-group').length < limit;if(active&&!ratingOn&&!visualOn)init()}
const observer=new MutationObserver(sync);observer.observe(root,{attributes:true,attributeFilter:['class']});const rating=document.getElementById('twRatingsPanel');if(rating)observer.observe(rating,{attributes:true,attributeFilter:['hidden']});const visual=document.getElementById('brokerResearch');if(visual)observer.observe(visual,{attributes:true,attributeFilter:['hidden']});document.addEventListener('research-mode-change',sync);
panel.querySelectorAll('[data-category]').forEach(b=>b.addEventListener('click',()=>{category=(category===b.dataset.category && category!=='全部')?'全部':b.dataset.category;recordingsOnly=false;selectedDay='';limit=30;render();drawCalendar();sync();panel.querySelector(`[data-category="${category}"]`)?.scrollIntoView({behavior:'smooth',block:'nearest',inline:'nearest'});}));
input.addEventListener('input',()=>{clearTimeout(searchTimer);searchTimer=setTimeout(()=>{query=clean(input.value);limit=30;fullTextSearch();sync()},250)});
panel.querySelector('#rmClear').addEventListener('click',()=>{input.value='';query='';searchHits=null;searchSeq++;clearTimeout(searchTimer);limit=30;render();sync()});
more.addEventListener('click',()=>{limit+=30;render()});
panel.querySelector('#rmDateToggle').addEventListener('click',()=>{const el=panel.querySelector('#rmCalendar');el.hidden=!el.hidden;if(!el.hidden)drawCalendar()});
recordingsButton.addEventListener('click',()=>{
  recordingsOnly = !recordingsOnly;
  limit = 30;
  render();
  drawCalendar();
  sync();
});
panel.querySelector('#rmLatest').addEventListener('click',()=>{selectedDay='';query='';input.value='';searchHits=null;searchSeq++;clearTimeout(searchTimer);limit=30;calendarMonth='';panel.querySelector('#rmCalendar').hidden=true;render();drawCalendar();sync();const target=cards.querySelector('.rm-date-group');if(target){target.open=true;target.scrollIntoView({behavior:'smooth',block:'start'});}else{panel.querySelector('.rm-date-tools').scrollIntoView({behavior:'smooth',block:'start'});}});
panel.querySelector('#rmCalendar').addEventListener('click',e=>{
 const b=e.target.closest('button');if(!b)return;
 if(b.dataset.rmMonth){const [y,m]=calendarMonth.split('-').map(Number);const d=new Date(y,m-1+Number(b.dataset.rmMonth),1);calendarMonth=`${d.getFullYear()}-${String(d.getMonth()+1).padStart(2,'0')}`;drawCalendar()}
 if(b.dataset.rmDay){selectedDay=b.dataset.rmDay;query='';input.value='';searchHits=null;searchSeq++;render();drawCalendar();sync()}
 if(b.dataset.rmAction==='today'){query='';input.value='';searchHits=null;searchSeq++;const d=new Date();calendarMonth=`${d.getFullYear()}-${String(d.getMonth()+1).padStart(2,'0')}`;selectedDay=`${calendarMonth}-${String(d.getDate()).padStart(2,'0')}`;render();drawCalendar()}
 if(b.dataset.rmAction==='clear'){selectedDay='';render();drawCalendar()}
 if(b.dataset.rmAction==='done')panel.querySelector('#rmCalendar').hidden=true;
});
let stockNavEpoch=0;
window.StockNavResearch={
 capture:()=>({category,recordingsOnly,query,selectedDay,calendarMonth,limit}),
 restore:async saved=>{++stockNavEpoch;clearTimeout(searchTimer);++searchSeq;category=saved.category;recordingsOnly=Boolean(saved.recordingsOnly);query=saved.query;selectedDay=saved.selectedDay;calendarMonth=saved.calendarMonth;limit=saved.limit;input.value=query;await fullTextSearch();sync();},
 open:async code=>{const epoch=++stockNavEpoch;clearTimeout(searchTimer);await init();for(let i=0;loading&&i<200;i++)await new Promise(r=>setTimeout(r,100));if(epoch!==stockNavEpoch)return;if(!loaded)throw Error('研究資料暫時無法載入，請重試');category='全部';recordingsOnly=false;selectedDay='';calendarMonth='';query=code;input.value=query;limit=30;searchHits=null;await fullTextSearch();sync();}
};
sync();
const prefetchResearch=()=>{if(!loaded&&!loading&&!document.hidden&&!navigator.connection?.saveData){loadResearchSources().catch(()=>{});window.MergedBusinessReports?.load?.().catch(()=>{});}};
// The full indexes and AI analyses are large. Prefetch only on navigation intent.
for (const event of ['pointerover', 'focusin']) {
  document.addEventListener(event, e => {
    if (e.target.closest?.('[data-p="reports"],[data-feature="reports"],[data-mobile-page="reports"]')) prefetchResearch();
  }, {passive:true});
}
})();


