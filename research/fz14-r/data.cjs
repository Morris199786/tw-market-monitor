const fs = require('node:fs');
const path = require('node:path');
const assert = require('node:assert/strict');
const core = require('../../assets/fz14-core.js');
function load(end) {
  const read = name => JSON.parse(fs.readFileSync(path.join(__dirname,'../../data',name+'.json')));
  const byDate = list => new Map(list.filter(r => r.date <= end).map(r => [r.date,r]));
  const archive = read('history/monitor-funds-2008-2023');
  const past = Array.isArray(archive) ? archive : archive.rows;
  const current = end<'2024' ? [] : read('market_monitor').rows;
  const funds = core.applyCombinedMargin([...byDate([...past,...current]).values()], read('market_margin_tpex').rows);
  const breadth = byDate([...read('history/monitor-breadth-2008-2023').all,
    ...(end<'2024' ? [] : read('market_breadth').series.all)]);
  const futures = read('history/foreign-futures-tx').rows;
  const rows = funds.map(f => {
    const b = breadth.get(f.date);
    assert.ok(b?.complete && Number.isFinite(b.pct20) && Number.isFinite(b.pct60) &&
      Number.isFinite(f.index) && f.index>0 && Number.isFinite(f.foreign) && f.margin>0, f.date);
    return {date:f.date,index:f.index,pct20:b.pct20,complete:b.complete};
  });
  assert.equal(rows[0].date,'2008-01-02');
  assert.equal(rows.at(-1).date,end);
  const risks = core.buildTwFz14(funds,[...breadth.values()],futures);
  assert.equal(risks.size,rows.length-125);
  const rec = core.buildTwRecovery(funds,[...breadth.values()],risks);
  const original = new Map([...risks].map(([d,r]) => [d,{
    level:r.level,red:r.level===3,rebound:rec.states.get(d).trigger,score:r.score,tx:r.futuresReady
  }]));
  return {rows,original};
}
module.exports = {load};
