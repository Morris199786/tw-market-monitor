// Separate the last settled Taiwan market session from the day being reviewed.
(() => {
  'use strict';
  const labels = {
    idle:'尚未確認', missing:'資料不足', watch:'觀察中', quick:'急彈觀察', risk:'等待退紅',
    late:'已超出範圍', cooldown:'暫停確認', confirm:'反彈確認', active:'持續追蹤',
    warning:'反彈轉弱', failed:'反彈失敗', ended:'追蹤結束'
  };
  const paths = {
    trend:'M3 5l6 12 5-8 3 4 5-9m-6 1 6-1-1 6',
    book:'M12 6Q7 3 2 5v14q5-2 10 1 5-3 10-1V5Q17 3 12 6v14',
    history:'M3 11a9 9 0 1 1 2 7M3 5v6h6m3-4v6l3 2',
    back:'M15 5l-7 7 7 7', next:'M9 5l7 7-7 7', close:'M5 5l14 14M19 5 5 19'
  };
  function icon(key){
    return '<svg aria-hidden="true" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round"><path d="'+paths[key]+'"/></svg>';
  }
  const price = n => Number.isFinite(n)?n.toLocaleString('zh-TW',{minimumFractionDigits:2,maximumFractionDigits:2}):'—';
  const signed = (n,suffix='%') => Number.isFinite(n)?(n>0?'+':'')+n.toFixed(2)+suffix:'—';
  const short = day => day.slice(5).replace('-','/');
  const badge = status => '<span class="rb-badge" data-status="'+status+'">'+labels[status]+'</span>';
  const metric = (label,value) => '<div><dt>'+label+'</dt><dd>'+value+'</dd></div>';
  const controls = `
    <button type="button" data-risk-rules aria-haspopup="dialog">${icon('book')}燈號規則</button>
    <button type="button" data-rules aria-haspopup="dialog">${icon('trend')}反彈規則</button>
    <button type="button" data-history aria-haspopup="dialog" disabled>${icon('history')}反彈紀錄</button>`;
  const rules = `
    <div class="rb-guide">
      <p>大盤燈號衡量整體風險。反彈訊號另看回檔後的價格和上漲家數，每個交易日收盤後判斷一次。大盤轉綠或出現「試單機會」，都不代表反彈已確認。</p>
      <h4>什麼時候會確認？</h4>
      <ol>
        <li><b>先有回檔</b>　大盤從波段高點下跌至少 5%，且這一波的低點也是近 20 個交易日最低收盤。</li>
        <li><b>反彈 3%～5%</b>　前低後 15 個交易日內收漲，指數站穩五日線或出現強勢普漲。若收盤曾超過前低 5%，回落也不補發。</li>
        <li><b>更多股票跟上</b>　站上月線的股票占比明顯增加，或多數個股上漲且這個占比回升。</li>
        <li><b>大盤風險下降</b>　FZ14 較 3 個交易日前至少降 10 分，當天為橘燈、黃燈或綠燈。紅燈期間只觀察。</li>
      </ol>
      <h4>確認後怎麼看？</h4>
      <p><b>次日開盤</b>　以確認時的前低為準。開盤低於前低或高於前低 5%，就略過這次進場。網站無法得知實際成交價，請自行核對。</p>
      <p>${badge('warning')} 收盤低於五日線，又遇到紅燈、廣度明顯下降或風險明顯升高。繼續追蹤，單獨轉紅不觸發出場。</p>
      <p>${badge('failed')} 從確認隔天起的 20 個交易日內，只要收盤低於原前低，模型就提示下一交易日開盤出場。盤中跌破或收盤剛好等於前低都不算失敗。</p>
      <p class="rb-example"><b>假設前低為 27,000 點</b><br>收盤在 27,810～28,350 點才可能確認。次日若開在 28,400 點就略過。確認後若收在 26,999 點，即使大盤亮綠燈也算失敗。</p>
      <p>滿 20 個交易日仍守住前低就結束追蹤。期間仍可能虧損。網站只顯示訊號，不會自動下單。</p>
      <details><summary>查看計算門檻</summary>
        <p>波段從高點回落 5% 後開始記錄低點，從低點回升滿 5% 後重新記錄高點。同一低點只確認一次，兩次確認至少間隔 11 個交易日。</p>
        <p>月線廣度指上市櫃股票收在 20 日均線上方的占比。廣度須比前低當天增加至少 5 個百分點，或比前一天增加且上漲家數占漲跌家數至少 70%。</p>
        <p>站穩指連續兩天收在五日線上。強勢普漲須收上三日線，漲幅至少 2% 且達前 20 日漲跌幅均方根的 1.25 倍，另須廣度回升、上漲占比至少 75%。</p>
        <p>急彈觀察指前低後 3 個交易日內收漲，距前低漲幅達 2.5%，且同時符合兩項廣度條件，仍須等待完整確認。</p>
        <p>轉弱時的廣度與風險都和確認日比較，門檻分別為減少至少 5 個百分點、增加至少 10 分。追蹤最後一天優先判斷失敗或結束。</p>
        <p>2018/09/12 前沿用未納入期貨的基礎風險分數。此後如期貨資料不足，暫停新確認，已確認的前低仍以收盤判斷。</p>
        <p>原有「試單機會」看近期紅燈、廣度與融資變化。</p>
      </details>
    </div>`;
  let source, states, dates, events, panel, dialog, historyButton;
  const rowStatus = new Set(['confirm','warning','failed']);
  const liveDetails = new Set(['watch','quick','risk','confirm','active','warning','failed','ended']);
  function reason(s){
    if(s.status==='idle' && s.swingLow>s.low && s.age<=15){
      return '本波低點 '+price(s.swingLow)+' 仍高於近 20 日最低收盤 '+price(s.low)+'（'+short(s.lowDate)+'）。';
    }
    return s.reason;
  }
  function body(s,review){
    const risk=source.risks.get(s.date);
    let html='<p class="rb-reason">'+reason(s)+'</p>';
    if(s.status==='failed'){
      html+='<div class="rb-action">'+(review?'當時':'')+'若仍持有，模型提示於下一交易日開盤出場。</div>';
    }
    if(review && risk?.futuresReady===false){
      html+='<p class="rb-note">當日使用基礎風險分數，未納入期貨。</p>';
    }
    if(source.recovery.get(s.date)?.trigger){
      html+='<p class="rb-note">當天的「試單機會」來自廣度與融資條件，和反彈確認分開判斷。</p>';
    }
    if(s.day>0){
      html+='<div class="rb-day">'+s.entryDate+' 確認　·　第 '+s.day+' / 20 個交易日</div>';
    }
    if(review || liveDetails.has(s.status) || s.entryDate){
      const lowName=s.entryDate?'固定前低':s.status==='idle'?'20 日低點':'觀察低點';
      const hasLow=Number.isFinite(s.low);
      html+='<dl class="rb-data">'+metric('加權指數收盤',price(s.index))+
        (hasLow?metric(lowName+' · '+short(s.lowDate),price(s.low)):'')+
        (hasLow?metric('收盤距低點',signed(s.rise)):'');
      if(s.status==='confirm')html+=metric('次日開盤上限',price(s.limit));
      else if(review || !s.day)html+=metric('大盤燈號',risk?['綠','黃','橘','紅'][risk.level]+'燈 · '+risk.score.toFixed(1):'資料待齊');
      else html+=metric('五日線',price(s.ma5));
      html+='</dl>';
    }
    if(s.status==='confirm'){
      html+='<p class="rb-note">次日開盤若低於前低或高於上限，就略過這次進場。確認後追蹤 20 個交易日。</p>';
      html+='<details class="rb-calc"><summary>核對次日開盤價</summary><label>加權指數開盤點位<input type="text" inputmode="decimal" autocomplete="off" maxlength="12" placeholder="請輸入開盤價"></label><output aria-live="polite"></output></details>';
    }else if(s.status==='warning'){
      html+='<p class="rb-note">仍在追蹤中，尚未觸發出場。</p>';
    }
    if(review && s.status==='confirm'){
      html+='<div class="rb-evidence"><b>確認依據</b><p>從高點回檔 '+s.correction.toFixed(2)+'%，前低後第 '+s.age+' 個交易日'+(s.hold?'站穩五日線':'出現強勢普漲')+'。</p>'+
        '<p>月線廣度較低點日 '+signed(s.breadthGain,' 個百分點')+'，上漲占比 '+s.adv.toFixed(1)+'%。</p>'+
        '<p>'+(risk.futuresReady?'FZ14 ':'基礎風險 ')+['綠','黃','橘','紅'][risk.level]+'燈 '+risk.score.toFixed(1)+' 分，較 3 個交易日前降 '+s.drop3.toFixed(1)+' 分。</p></div>';
    }
    if(review && s.day>0){
      html+='<button type="button" class="rb-jump" data-confirm="'+s.entryDate+'">回看確認日 '+s.entryDate+icon('next')+'</button>';
    }
    return html;
  }
  function wireCalc(root,s){
    const input=root.querySelector('.rb-calc input');
    if(!input)return;
    const out=root.querySelector('.rb-calc output');
    input.oninput=()=>{
      const raw=input.value.trim();
      const v=/^(?:\d+|\d{1,3}(?:,\d{3})+)(?:\.\d{1,2})?$/.test(raw)?Number(raw.replaceAll(',','')):NaN;
      const check=Fz14Support.checkPrice(s.low,v);
      if(!check){out.textContent=raw?'請輸入正數，最多兩位小數。':'';return;}
      out.textContent='開盤距前低 '+signed(check.rise)+'。'+({
        below:'低於前低，略過進場。待收盤再判斷是否失敗。',
        above:'超出 5% 上限，略過進場。',
        inside:'在範圍內。從開盤回到前低的跌幅為 '+Math.abs(check.toFloor).toFixed(2)+'%。'
      })[check.position];
    };
  }
  function selectDay(day){
    const input=dialog.querySelector('input[type=date]');
    const result=dialog.querySelector('[data-result]');
    input.value=day;
    const s=states.get(day);
    const after=dates.findIndex(d=>d>day);
    const next=after===-1?dates.length:after;
    const prev=next-(s?2:1);
    for(const [key,i] of [['prev',prev],['next',next]]){
      const button=dialog.querySelector('[data-'+key+']');
      button.disabled=!dates[i] || !day;
      button.onclick=()=>selectDay(dates[i]);
    }
    dialog.querySelector('select').value='';
    result.innerHTML=s?'<div class="rb-head">'+badge(s.status)+'<time>'+day+' 收盤</time></div>'+body(s,true):
      '<p class="rb-reason">這天沒有交易資料，請選擇其他日期。</p>';
    const jump=result.querySelector('[data-confirm]');
    if(jump)jump.onclick=()=>selectDay(jump.dataset.confirm);
    wireCalc(result,s);
    dialog.scrollTop=0;
  }
  function openDialog(day, riskDetails){
    const title=riskDetails?'大盤燈號判斷規則':day?'反彈紀錄':'反彈訊號怎麼看';
    dialog.innerHTML='<div class="rb-title"><h3 id="rb-title">'+title+'</h3><button type="button" aria-label="關閉" autofocus>'+icon('close')+'</button></div>';
    dialog.querySelector('button').onclick=()=>dialog.close();
    if(riskDetails){
      // Read after each refresh so the explanation matches the current risk score.
      const guide=document.createElement('div');
      guide.className='rb-guide rb-risk-guide';
      for(const el of riskDetails.children){
        if(el.tagName==='SUMMARY')continue;
        const copy=el.cloneNode(true);
        copy.removeAttribute('data-factors');
        guide.append(copy);
      }
      dialog.append(guide);
    }else if(day){
      dialog.insertAdjacentHTML('beforeend',`
        <div class="rb-review">
          <select aria-label="跳至歷次確認或失敗"><option value="" disabled>跳至歷次確認或失敗</option></select>
          <div class="rb-nav"><button type="button" data-prev aria-label="前一交易日">${icon('back')}</button>
            <input type="date" aria-label="查詢日期" min="${dates[0]}" max="${dates.at(-1)}">
            <button type="button" data-next aria-label="下一交易日">${icon('next')}</button></div>
          <div data-result aria-live="polite"></div>
        </div>`);
      const list=dialog.querySelector('select');
      for(const d of events)list.add(new Option(d+'　'+labels[states.get(d).status],d));
      list.onchange=()=>selectDay(list.value);
      const date=dialog.querySelector('input');
      date.onchange=()=>selectDay(date.value);
      selectDay(day);
    }else dialog.insertAdjacentHTML('beforeend',rules);
    if(!dialog.open)dialog.showModal();
    dialog.scrollTop=0;
  }
  function mount(risk){
    panel=document.createElement('section');
    panel.className='rb-panel';
    panel.setAttribute('data-rebound-panel','');
    panel.setAttribute('aria-label','大盤反彈訊號');
    const riskDetails=risk.querySelector(':scope > details');
    const links=document.createElement('div');
    links.className='rb-links';
    links.innerHTML=controls;
    historyButton=links.querySelector('[data-history]');
    links.querySelector('[data-risk-rules]').onclick=()=>openDialog(null,riskDetails);
    links.querySelector('[data-rules]').onclick=()=>openDialog();
    historyButton.onclick=()=>openDialog(events[0]||dates.at(-1));
    risk.classList.add('rb-merged');
    risk.setAttribute('aria-label','大盤綜合燈號與反彈訊號');
    risk.append(panel,links);
    // paintTwRisk writes the latest score breakdown into this element.
    if(riskDetails)riskDetails.hidden=true;
    else links.querySelector('[data-risk-rules]').hidden=true;
    dialog=document.createElement('dialog');
    dialog.setAttribute('aria-labelledby','rb-title');
    dialog.className='rb-dialog';
    dialog.onclick=e=>{
      if(e.target!==dialog)return;
      const r=dialog.getBoundingClientRect();
      if(e.clientX<r.left||e.clientX>r.right||e.clientY<r.top||e.clientY>r.bottom)dialog.close();
    };
    dialog.onclose=()=>{if(!dialog.open)dialog.replaceChildren();};
    risk.after(dialog);
  }
  function renderLatest(){
    const s=states.get(dates.at(-1));
    panel.dataset.reboundDate=s.date;
    panel.innerHTML='<div class="rb-head"><h3>'+icon('trend')+'反彈訊號</h3>'+badge(s.status)+'</div>'+body(s,false);
    historyButton.disabled=false;
    wireCalc(panel,s);
  }
  function tagRows(root){
    for(const cell of root.querySelectorAll('.mm-composite-date[data-session]')){
      const day=cell.dataset.session;
      const status=states?.get(day)?.status;
      const old=cell.querySelector('.rb-marker');
      if(old && old.dataset.status===status)continue;
      old?.remove();
      if(!rowStatus.has(status))continue;
      const button=document.createElement('button');
      button.type='button';
      button.className='rb-marker';
      button.dataset.status=status;
      button.textContent=labels[status];
      button.setAttribute('aria-haspopup','dialog');
      button.setAttribute('aria-label',day+' '+labels[status]+'，查看當日反彈訊號');
      button.onclick=()=>openDialog(day);
      cell.append(button);
    }
  }
  function update(){
    const root=document.querySelector('#marketMonitor .mm-composite-page');
    const risk=root?.querySelector('[data-tw-risk]');
    if(!risk)return;
    if(!panel?.isConnected)mount(risk);
    const snapshot=typeof twReboundSource==='undefined'?null:twReboundSource;
    if(!snapshot?.funds.length || typeof Fz14Support==='undefined'){
      historyButton.disabled=true;
      panel.innerHTML='<div class="rb-head"><h3>'+icon('trend')+'反彈訊號</h3>'+badge('missing')+'</div><p class="rb-reason">等待市場資料，暫時無法判斷。</p>';
      return;
    }
    if(source!==snapshot){
      try{
        const rows=Fz14Support.align(snapshot.funds,snapshot.breadth);
        states=Fz14Support.build(rows,snapshot.risks,snapshot.futuresFrom);
        dates=[...states.keys()];
        events=dates.filter(d=>['confirm','failed'].includes(states.get(d).status)).reverse();
        source=snapshot;
        renderLatest();
        if(dialog.open && dialog.querySelector('[data-result]'))openDialog(dialog.querySelector('input[type=date]').value || dates.at(-1));
      }catch(err){
        console.error('Taiwan rebound tracker unavailable',err);
        source=states=null;
        historyButton.disabled=true;
        dialog.close();
        panel.textContent='反彈訊號暫時無法計算，請重新整理。';
      }
    }
    tagRows(root);
  }
  document.addEventListener('tw-market-risk-updated',update);
  update();
})();
