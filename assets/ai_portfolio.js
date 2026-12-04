/* M7 forward portfolio. Historical backtest never enters the live ledger. */
(()=>{'use strict';
let live=null,history=null,tab='hold',pending=null;
const esc=s=>String(s??'').replace(/[&<>"']/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
const money=n=>Number(n||0).toLocaleString('zh-TW',{maximumFractionDigits:0});
const pct=n=>Number.isFinite(n)?n.toFixed(2)+'%':'—';
const tone=n=>n>0?'m7-up':n<0?'m7-down':'';
const get=async path=>{const r=await fetch(path,{cache:'no-cache'});if(!r.ok)throw Error(path);return r.json()};
const metric=(k,v,sub='')=>'<div class="m7-metric"><small>'+k+'</small><strong>'+v+'</strong><small>'+sub+'</small></div>';
const table=(head,rows)=>'<div class="m7-table"><table><thead><tr>'+head.map(x=>'<th>'+x+'</th>').join('')+'</tr></thead><tbody>'+rows.map(row=>'<tr>'+row.map(x=>'<td>'+x+'</td>').join('')+'</tr>').join('')+'</tbody></table></div>';
function draw(){
 const root=document.getElementById('aiPortfolioRoot');if(!root||!live)return;
 const a=live,n=a.next_decision||{},positions=a.positions||[],candidates=n.candidates||a.initial_candidates||[],ret=(a.equity/a.initial-1)*100;
 const cash=a.cash||0,debt=a.debt||0,mv=a.stock_value||0,actual=a.exposure||0;
 const kpis=metric('自有資產淨值',money(a.equity),'初始 '+money(a.initial))+metric('累積淨報酬','<span class="'+tone(ret)+'">'+pct(ret)+'</span>','自 '+a.start)+metric('實際持股水位',pct(actual),'下一交易日目標 '+pct(n.target))+metric('融資本金',money(debt),'維持率 '+pct(a.maintenance));
 let body='';
 if(tab==='hold')body='<h3>目前持股 <span class="m7-muted">'+positions.length+' / 5</span></h3>'+(positions.length?table(['股票','成交成本','收盤價','市值','融資本金'],positions.map(p=>[esc(p.ticker+' '+p.name),money(p.entry_adjusted),money(p.mark),money(p.shares*p.mark),money(p.principal)])):'<p class="m7-empty">尚未建倉。首批名單於下一交易日開盤模擬成交。</p>')+'<h3>帳務結構</h3>'+table(['項目','金額'],[['現金',money(cash)],['股票市值',money(mv)],['應收權益',money(a.receivables)],['融資本金',money(debt)],['應計利息',money(a.accrued)],['已累積融資利息',money(a.interest_total)]]);
 if(tab==='plan')body='<h3>下一交易日名單</h3><p class="m7-muted">訊號日 '+esc(n.signal_date||a.start)+' · 風險分數 '+(Number.isFinite(n.score)?n.score.toFixed(2):'—')+' · '+(n.defensive?'防禦':'動態配置')+'</p>'+table(['順序','股票','綜合強度','操作'],candidates.map((p,i)=>[i+1,esc(p.ticker+' '+p.name),Number.isFinite(p.score)?p.score.toFixed(2):'—',p.held?'續抱':'新建倉候選']))+'<p class="m7-muted">實際成交依開盤價、融資維持率及可用現金；舊股不補買。</p>';
 if(tab==='trades')body='<h3>交易紀錄</h3>'+((a.journal||[]).length?table(['日期','股票','操作','成交金額','費稅','本金'],[...a.journal].reverse().map(x=>[esc(x.date),esc(x.ticker+' '+x.name),({buy:'買入',sell:'賣出',trim:'減碼'})[x.kind],money(x.gross),money(x.fee+x.tax),money(x.principal)])):'<p class="m7-empty">尚無交易。</p>');
 if(tab==='history'){let h=history,m=h?.metrics;body='<h3>獨立歷史回測</h3><p class="m7-muted">與12/4開始的正式帳戶完全分開，不承接歷史持倉。</p>'+(m?'<div class="m7-metrics">'+metric('累積淨報酬',pct(m.ret))+metric('最大回撤',pct(m.dd))+metric('2025年',pct(m.year2025))+metric('2026年',pct(m.year2026))+'</div>'+table(['回測期間','股票池','初始資金'],[[esc(h.start+' ～ '+h.date),'308檔',money(h.initial)]])+table(['項目','數值'],[['Sharpe',m.sharpe.toFixed(3)],['Calmar',m.calmar.toFixed(3)],['交易費稅',money(m.fees)],['融資利息',money(m.interest)]]):'<p>歷史資料尚未載入。</p>');}
 root.innerHTML='<div class="m7-head"><div><small>M7 / FORWARD PORTFOLIO</small><h2>強勢股動態融資策略</h2><p>訊號 '+esc(a.date)+' · '+(a.status==='awaiting_first_open'?'等待首次開盤':'正式模擬運作')+'</p></div><a href="https://m7-strategy-guide.vercel.app/" target="_blank" rel="noopener">策略說明 ↗</a></div><div class="m7-metrics">'+kpis+'</div><div class="m7-tabs" role="tablist">'+[['hold','持倉與帳務'],['plan','下次名單'],['trades','交易紀錄'],['history','歷史回測']].map(([id,label])=>'<button role="tab" aria-selected="'+(id===tab)+'" data-m7-tab="'+id+'">'+label+'</button>').join('')+'</div><div class="m7-panel">'+body+'</div><details class="m7-rules"><summary>M7交易規則</summary><p>股票池僅市場熱力圖；5、10、20日正報酬且勝過加權指數、距21日高點不超過12.5%，價格動能85%＋量能15%。最多5檔，跌出前五仍可依15日相對強度與距高點22.5%條件續抱；原始進場價下跌超過15%停損。</p><p>一般目標100%，低風險最高200%，風險≥70進入25%防禦；連續3日低於50才解除，每日目標上調最多25個百分點。分數≥55且曝險超過目標40個百分點時主動減碼。新建倉60%融資，手續費0.0399%最低20元、賣出稅0.3%、年息6.25%，零滑價。歷史績效不代表未來。</p></details>';
 root.querySelectorAll('[data-m7-tab]').forEach(b=>b.onclick=async()=>{tab=b.dataset.m7Tab;if(tab==='history'&&!history){try{history=await get('./data/ai_m7_summary.json')}catch{}}draw()});
}
function load(){if(!pending)pending=get('./data/ai_m7_live.json').then(a=>{if(a.model!=='M7'||a.schema!==7)throw Error('invalid M7 ledger');live=a;draw()}).catch(()=>{const root=document.getElementById('aiPortfolioRoot');if(root&&!live)root.innerHTML='<p class="m7-empty">M7帳本暫時無法讀取，請重新整理。</p>'}).finally(()=>pending=null);return pending;}
window.renderAiPortfolio=force=>{if(live)draw();return force||!live?load():Promise.resolve()};
load();
})();
