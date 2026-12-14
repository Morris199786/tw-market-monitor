// Shadow panel only. Never write to the shared FZ14 maps or account exports.
(() => {
  let snapshot, panel;
  function render() {
    if (!panel.open) return;
    const out = panel.querySelector('[data-shadow-result]');
    const selected = panel.querySelector('input').value;
    const rows = twCompositeFunds;
    const date = selected || rows.at(-1)?.date;
    const risk = twRiskByDate.get(date);
    out.replaceChildren();
    function line(text, bold=false) {
      const p=document.createElement('p');
      p.style.margin='8px 0';
      if (bold) p.style.cssText='font-weight:700;color:var(--text,inherit);font-size:14px';
      p.textContent=text;
      out.append(p);
    }
    if (!risk) {
      line('此日無完整評分，請選擇其他交易日。');
      return;
    }
    if (snapshot?.risk!==twRiskByDate || snapshot.rows!==rows || snapshot.breadth!==twCompositeBreadth) {
      const byDate=new Map(twCompositeBreadth.map(b=>[b.date,b]));
      const series=rows.map(({date,index})=>{
        const b=byDate.get(date);
        return {date,index,complete:b?.complete,pct20:b?.pct20};
      });
      snapshot={risk:twRiskByDate,rows,breadth:twCompositeBreadth,states:buildFz14R(series,twRiskByDate)};
    }
    const s=snapshot.states.get(date);
    if (!s || s.red===null) {
      line('此日價格或廣度資料不足。');
      return;
    }
    const trial=twRecoveryByDate.get(date)?.trigger;
    const label=s.red?'確認紅燈':risk.level===3?'紅燈未獲確認':'未觸發紅燈';
    const fmt=x=>x.toFixed(2);
    line(date+'　原版 '+twRiskNames[risk.level]+' · '+(trial?'試單機會':'無試單訊號'),true);
    line('FZ14-R　'+label+' · '+(s.rebound?'反彈觀察':'無反彈訊號'),true);
    line('收盤 '+fmt(s.index)+'，5 日線 '+fmt(s.shortMA)+'，10 日線 '+fmt(s.ma10)+'。距前 5 日與當日最高收盤回落 '+fmt(s.fall5)+'%，單日漲跌 '+fmt(s.change)+'%，20 日波動 '+fmt(s.rms)+'%。');
    line('站上月線比率 '+fmt(s.pct20)+'%，單日變化 '+fmt(s.rise)+' 個百分點，5 日變化 '+fmt(s.change5)+' 個百分點。前 10 日相對各自 60 日高點的最大回撤 '+fmt(s.recentDD)+'%。');
    line('原版紅燈需有價格和廣度壓力才確認。反彈觀察要求先回落至少 5%，當天收漲、站上 5 日線，廣度增加至少 5 個百分點。此提示不解除警戒，也不作為試單指令。');
    line('2019 至 2026/12/11 回測中，實驗版多抓到 5 次反彈，也多漏掉 2 次修正。反彈提示後 10 日先跌 3% 的比例為 32.7%，原版為 20.6%。');
  }
  function update() {
    const card=document.querySelector('[data-tw-risk]');
    if (!card) return;
    if (!panel || !card.contains(panel)) {
      panel=document.createElement('details');
      panel.dataset.fz14R='';
      panel.style.cssText='font-size:13px;line-height:1.65;overflow-wrap:anywhere';
      panel.innerHTML='<summary>FZ14-R 實驗對照｜紅燈與反彈</summary>'+
        '<label style="display:block;margin-top:10px">回看交易日　<input type="date" min="2008-07-08" style="max-width:100%;font-size:16px"></label>'+
        '<small>清空日期可回到最新資料</small><div data-shadow-result aria-live="polite"></div>';
      panel.addEventListener('toggle',render);
      panel.querySelector('input').addEventListener('change',render);
      card.append(panel);
    }
    panel.querySelector('input').max=twCompositeFunds.at(-1)?.date || '';
    render();
  }
  document.addEventListener('tw-market-risk-updated',update);
})();
