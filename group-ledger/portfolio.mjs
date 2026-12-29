// Pure cash-account replay. The approved opening is an end-of-day snapshot.
// Money uses millionths internally. Only normalized numeric values leave the module.
const SCALE = 1_000_000;
const max = BigInt(Number.MAX_SAFE_INTEGER);
function requireValue(ok, message) {
  if (!ok) throw new Error(message);
}
function money(value, field, positive = false) {
  const scaled = Math.round(value * SCALE);
  requireValue(Number.isFinite(value) && Number.isSafeInteger(scaled) &&
    (!positive || scaled > 0) && Math.abs(value - scaled / SCALE) < 1e-8, '金額異常 ' + field);
  return BigInt(scaled);
}
function asNumber(n) {
  requireValue(n <= max && n >= -max, '金額超過可精確計算範圍');
  return Number(n) / SCALE;
}
function roundRatio(n, d) {
  return (n + d / 2n) / d; // nonnegative monetary amounts
}
function date(value) {
  requireValue(typeof value === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(value)
    && Number.isFinite(Date.parse(value)) && new Date(value).toISOString().slice(0,10) === value,
    '日期格式錯誤');
  return value;
}
function symbolAndCount(item) {
  requireValue(typeof item?.ticker === 'string' && /^(?:\d{4,6}|\d{5}[A-Z])$/.test(item.ticker),
    '代號格式錯誤');
  requireValue(Number.isSafeInteger(item.shares) && item.shares > 0, '股數錯誤 ' + item.ticker);
}
const percent = (n,d) => d ? 100 * Number(n) / Number(d) : null;
const text = value => typeof value === 'string' ? value.trim() : '';

// Opening cost and closedCost are total basis amounts, realized excludes dividends.
// Supply only confirmed tickets in execution order. Amount is the actual net cash
// outlay/proceeds, inclusive of all charges. Both group queries and the daily
// marked portfolio use the same replay, including partial-sale rounding.
function replay(opening,tickets,end) {
  const start = date(opening?.date);
  requireValue(date(end) >= start, '行情日期與結算日不符');
  requireValue(Array.isArray(opening.positions) && Array.isArray(tickets), '缺少期初或成交清單');
  const capital = money(opening.capital,'本金',true), members = opening.members;
  requireValue(Number.isSafeInteger(members) && members > 0, '人數錯誤');
  const dividends = money(opening.dividends,'累計已領配息');
  let cash = money(opening.cash,'期初現金');
  let realized = money(opening.realized,'累計已實現價差');
  let closedCost = money(opening.closedCost,'累計已結算成本');
  requireValue(cash >= 0n && dividends >= 0n && closedCost >= 0n, '期初金額不可為負');
  const holdings = new Map();
  let basis = 0n, allocated = 0n;
  for (const item of opening.positions) {
    symbolAndCount(item);
    const {ticker,name,shares} = item;
    requireValue(!holdings.has(ticker), '期初重複持股 ' + ticker);
    const cost = money(item.cost, ticker + ' 期初總成本', true);
    // A position's distributions are a subset of dividends already in cash.
    // Unallocated amounts, including those in older snapshots, are closed.
    const {dividends:paid = 0} = item;
    const payout = money(paid, ticker + ' 持股配息');
    requireValue(paid >= 0, '持股配息不可為負');
    allocated += payout;
    holdings.set(ticker,{ticker,name,shares,cost,dividends:payout});
    basis += cost;
  }
  requireValue(allocated <= dividends, '持股配息超過累計已領配息');
  requireValue(cash + basis === capital + realized + dividends, '期初現金與持股成本不平衡');

  let previous = start;
  const seen = new Set();
  for (const ticket of tickets) {
    const day = date(ticket?.day);
    requireValue(day > start && day >= previous && day <= end, '成交重複計入期初或日期順序錯誤 ' + day);
    previous = day;
    for (const key of ['id','event_id','message_id']) {
      if (ticket[key] == null) continue;
      const token = key + '/' + ticket[key];
      requireValue(!seen.has(token), '重複成交');
      seen.add(token);
    }
    const {action} = ticket;
    const fill = typeof ticket.data === 'string' ? JSON.parse(ticket.data) : ticket.data;
    symbolAndCount(fill);
    const {ticker,shares} = fill;
    requireValue((action === 'buy' || action === 'sell') && (!fill.side || fill.side === action),
      '非已確認成交或方向不符 ' + ticker);
    const amount = money(fill.amount, ticker + ' 實付或實收', true);
    const h = holdings.get(ticker);
    if (action === 'buy') {
      requireValue(cash >= amount, day+' 現金不足 '+ticker);
      const quantity = (h?.shares ?? 0) + shares;
      requireValue(Number.isSafeInteger(quantity), '持股數量超出範圍');
      holdings.set(ticker,{ticker,name:h?.name || fill.name,shares:quantity,
        cost:(h?.cost ?? 0n)+amount,dividends:h?.dividends ?? 0n});
      cash -= amount;
    } else {
      requireValue(h && shares <= h.shares, day+' 超賣 '+ticker);
      const sold = roundRatio(h.cost * BigInt(shares),BigInt(h.shares));
      cash += amount;
      closedCost += sold;
      realized += amount - sold;
      h.cost -= sold;
      h.shares -= shares;
      // A partial sale keeps this holding's payout. Reopening starts at zero.
      if (!h.shares) holdings.delete(ticker);
    }
  }

  return {capital,members,dividends,cash,realized,closedCost,holdings};
}

export function confirmedHoldings(opening,tickets,day) {
  const {cash,holdings}=replay(opening,tickets,day);
  // Sum the remaining basis before rounding any per-share averages.
  let basis=0n;
  for(const h of holdings.values())basis+=h.cost;
  return {cash:asNumber(cash),heldCost:asNumber(basis),positions:Array.from(holdings.values(),h=>({
    ticker:h.ticker,name:text(h.name),shares:h.shares,average:asNumber(h.cost)/h.shares
  }))};
}

// The fee rate applies only to remaining holdings. Returned *Pct values are
// percentage points. A zero denominator returns null.
export function portfolio(opening, tickets, market, {rate,etfRate,asOf=market?.date}={}) {
  const end = date(market?.date);
  requireValue(end === date(asOf), '行情日期與結算日不符');
  requireValue(Number.isFinite(rate) && rate >= 0 && rate < 1, '請指定賣出費用率');
  const commonRate = money(rate, '賣出費用率');
  if(etfRate!==undefined) requireValue(Number.isFinite(etfRate) && etfRate >= 0 && etfRate < 1,'ETF 賣出費用率錯誤');
  const {capital,members,dividends,cash,realized,closedCost,holdings}=replay(opening,tickets,end);
  let heldCost = 0n, heldDividends = 0n, marketValue = 0n, estimatedFees = 0n;
  const positions = [];
  for (const h of holdings.values()) {
    const {ticker,shares,cost} = h;
    const q = market.quotes?.[ticker];
    requireValue(q && Number.isFinite(q.close) && q.close > 0 &&
      (q.date === undefined || q.date === end) && (q.session === undefined || q.session === end),
      end+' 缺少當日收盤價 '+ticker);
    const value = money(q.close, ticker + ' 收盤價', true) * BigInt(shares);
    // Require an explicit ETF rate instead of inheriting the stock tax.
    const feeRate=ticker.startsWith('00')?money(etfRate,'ETF 賣出費用率'):commonRate;
    const fee = roundRatio(value * feeRate, BigInt(SCALE));
    const net = value - fee, pnl = net - cost + h.dividends;
    heldCost += cost;
    heldDividends += h.dividends;
    marketValue += value;
    estimatedFees += fee;
    positions.push({ticker,name:text(q.name)||text(h.name)||ticker,shares,
      cost:asNumber(cost),average:asNumber(cost)/shares,close:q.close,
      marketValue:asNumber(value),estimatedFees:asNumber(fee),netValue:asNumber(net),
      dividends:asNumber(h.dividends),pnl:asNumber(pnl),returnPct:percent(pnl,cost)});
  }
  const netValue = marketValue - estimatedFees, assets = cash + netValue;
  const unrealized = netValue - heldCost, totalCost = closedCost + heldCost;
  const closedDividends = dividends - heldDividends;
  const heldPnl = unrealized + heldDividends, closedPnl = realized + closedDividends;
  const totalPnl = realized + dividends + unrealized;
  requireValue(assets === capital + totalPnl, '結算金額不平衡');
  for (const p of positions) p.weightPct = percent(p.netValue,asNumber(netValue));

  const taiexBase = money(opening.taiexBase,'大盤基準',true);
  const etfBase = money(opening.etfBase,'ETF 基準',true);
  const taiex = money(market.taiex,'大盤收盤',true), etf = money(market.etf,'ETF 收盤',true);
  const distributions = money(market.etfDistributions ?? opening.etfDistributions,'ETF 累計每股配息');
  requireValue(distributions >= 0n, 'ETF 累計每股配息不可為負');
  return {
    date:end,capital:asNumber(capital),members,perMemberCapital:asNumber(capital)/members,
    cash:asNumber(cash),realized:asNumber(realized),closedCost:asNumber(closedCost),
    dividends:asNumber(dividends),positions,heldCost:asNumber(heldCost),
    heldDividends:asNumber(heldDividends),closedDividends:asNumber(closedDividends),
    heldPnl:asNumber(heldPnl),heldReturnPct:percent(heldPnl,heldCost),
    closedPnl:asNumber(closedPnl),closedReturnPct:percent(closedPnl,closedCost),
    marketValue:asNumber(marketValue),estimatedFees:asNumber(estimatedFees),netValue:asNumber(netValue),
    unrealized:asNumber(unrealized),unrealizedPct:percent(unrealized,heldCost),
    realizedPct:percent(realized,closedCost),totalCost:asNumber(totalCost),totalPnl:asNumber(totalPnl),
    costReturnPct:percent(totalPnl,totalCost),assets:asNumber(assets),capitalReturnPct:percent(totalPnl,capital),
    index:percent(assets,capital),perMember:asNumber(totalPnl)/members,
    exposurePct:percent(netValue,assets),turnoverPct:percent(totalCost,capital),
    taiex:market.taiex,taiexReturnPct:percent(taiex-taiexBase,taiexBase),
    etf:market.etf,etfDistributions:asNumber(distributions),etfReturnPct:percent(etf+distributions-etfBase,etfBase)
  };
}
