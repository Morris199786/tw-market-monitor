// Standalone public quote backup. No account, order, delivery or D1 access.
import {readFile, writeFile} from 'node:fs/promises';
import {join} from 'node:path';
import {setTimeout as sleep} from 'node:timers/promises';
import {pathToFileURL} from 'node:url';
import {isDeepStrictEqual} from 'node:util';
import {isTradingDay, nextTradingDay} from '../personal/calendar.mjs';
import {fetchRankQuotes} from '../personal/rank-quotes.mjs';
import {marginInputsHash, rankCandidates} from '../personal/intraday-rank.mjs';

const minute = 60_000;
const taipei = ms => new Date(ms + 8 * 3600_000).toISOString().slice(0, 19) + '+08:00';

function preview(base, quotes, now) {
  const {covered, universe, top} = rankCandidates(base, quotes, 'margin');
  const top5 = top.map(({ticker, name, price, score}, i) => {
    if (typeof name !== 'string' || !name.trim() || [...name].length > 80 ||
        /[\p{C}\p{Z}]/u.test(name.replaceAll(' ', '')) ||
        !Number.isFinite(score) || score < 0 || score > 100) throw Error('Invalid ranking row');
    const quote = quotes.stocks.get(ticker);
    const upper = quote.limitUpPrice ?? null;
    return {rank:i+1, ticker, name, score, close:price, price,
      limit_up:upper === null ? null : price === upper, limit_up_price:upper,
      quote_time:taipei(quote.time)};
  });
  return {as_of_date:base.date, updated_at:taipei(now), model:'VC-P2',
    price_mode:'intraday_preview', status:'ok', next_trading_day:nextTradingDay(base.date),
    covered, universe, top5};
}

export async function capture(base, {clock = Date.now, pause = sleep, request = fetch} = {}) {
  const day = taipei(clock()).slice(0, 10);
  if (base?.schema !== 1 || base.date !== day || !isTradingDay(day) ||
      !isTradingDay(base.previous) || nextTradingDay(base.previous) !== day ||
      !nextTradingDay(day) || !Object.values(base.stocks || {}).some(s => s.margin === true))
    throw Error('No verified VC-P2 history for this session');
  const release = Date.parse(day + 'T13:20:00+08:00');
  const until = async time => {
    const delay = time - clock();
    if (delay > 0) await pause(delay);
  };
  const options = {clock, pause, request, keepPartial:true};
  let seed;
  // One warm sweep in each available minute. A delayed start must not replay missed slots.
  for (let slot = release - 15 * minute; slot < release; slot += minute) {
    const prepare = slot === release - minute;
    await until(slot + (prepare ? 5000 : 0));
    if (clock() >= slot + minute - 2500) continue;
    try {
      seed = await fetchRankQuotes(base, {...options, warm:!prepare, prepare, seed});
      console.log('VC_P2_SAMPLE', taipei(slot), seed.stocks.size);
    } catch (error) {
      console.warn('VC_P2_SAMPLE_SKIPPED', taipei(slot), error.message);
    }
  }
  for (const slot of [release, release + minute]) {
    await until(slot);
    if (clock() > release + 90_000) break;
    try {
      // Request all live prints at release, even those sampled earlier. On retry
      // request only gaps. Always fetch the benchmark again, never seed its value.
      const live = await fetchRankQuotes(base, {...options,
        seed:slot === release ? undefined : {day, stocks:seed?.stocks}});
      const now = clock();
      if (now < release || now >= release + 2 * minute) break;
      // Only keep actual trades already vetted by fetchRankQuotes for this
      // session and exchange. Preserve the original timestamp, never the poll time.
      for (const [ticker, q] of seed?.stocks || []) {
        if (now - q.time <= 20 * minute && q.time > (live.stocks.get(ticker)?.time ?? 0))
          live.stocks.set(ticker, q);
      }
      seed = live;
      return preview(base, live, now);
    } catch (error) {
      console.warn('VC_P2_CAPTURE_INCOMPLETE', taipei(clock()), error.message);
    }
  }
  throw Error('No complete VC-P2 preview in the 13:20 capture window');
}

// Keep the fingerprint paired with the exact sample from this process. Never
// recompute it from a newer checkout or from the winning archive on a retry.
export async function captureArtifact(base, options) {
  const snapshot = await capture(base, options);
  return {inputs_sha256:await marginInputsHash(base), snapshot};
}

export async function publishCompanion(data, day, {inputs_sha256, snapshot}) {
  if (!isTradingDay(day) || snapshot?.as_of_date !== day || snapshot.status !== 'ok' ||
      snapshot.model !== 'VC-P2' || snapshot.price_mode !== 'intraday_preview' ||
      snapshot.next_trading_day !== nextTradingDay(day) || !/^[a-f0-9]{64}$/.test(inputs_sha256))
    throw Error('Invalid M7 preview artifact');
  const dir = join(data, 'history', 'top5-1320', day);
  const archive = JSON.parse(await readFile(join(dir, 'vcp2_top5_1320.json'), 'utf8'));
  // publish() can preserve a previously successful Worker capture. Even if
  // tickers match, its prices, publication time or underlying pool may differ.
  if (!isDeepStrictEqual(snapshot, archive)) return 'different-archive';
  const file = join(dir, 'vcp2_m7_1320.json');
  try {
    await writeFile(file, JSON.stringify({inputs_sha256, snapshot}) + '\n', {flag:'wx'});
    return 'created';
  } catch (error) {
    if (error.code !== 'EEXIST') throw error;
    return 'preserved';
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const target = join(process.env.RUNNER_TEMP, 'vcp2-capture.json');
  if (process.argv[2] === '--companion') {
    const artifact = JSON.parse(await readFile(target, 'utf8'));
    console.log('VC_P2_M7', await publishCompanion('data', process.env.TARGET, artifact));
  } else {
    const base = JSON.parse(await readFile('personal/rank_base.json', 'utf8'));
    const artifact = await captureArtifact(base);
    await writeFile(target, JSON.stringify(artifact) + '\n', {flag:'wx'});
    const result = artifact.snapshot;
    console.log('VC_P2_CAPTURED', result.updated_at, result.covered, result.universe);
  }
}
