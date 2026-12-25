import assert from 'node:assert/strict';
import test from 'node:test';
import {homeIndex, recentReports, reportDates} from '../scripts/build_site_data.mjs';

test('home index keeps recent rows and the current twin of a recovered quarter', () => {
  const q = publish_date => ({reports: [{ticker: '1', period: '2026-Q3', publish_date, eps: 1}]});
  const {sources} = homeIndex({
    'self_reports.json': {items: [{ticker: '1', publish_date: '2026-12-24', detail: 'x'}, {ticker: '2', publish_date: '2026-10-01'}]},
    'quarterly_earnings.json': q('2026-11-01'), 'quarterly_earnings_recovered.json': q('2026-12-24')
  }, '2026-12-25');
  assert.deepEqual(sources['./data/self_reports.json'], {items: [{ticker: '1', publish_date: '2026-12-24'}]});
  assert.equal(sources['./data/quarterly_earnings.json'].reports.length, 1);
  assert.equal(sources['./data/reports.json'], undefined); // missing source: the page loads the full file
});

test('report preview has whole days only, and needs every source', () => {
  const day = date => ({id: date, date, broker: '元大'});
  const sources = {
    'reports.json': {items: ['2026-12-24', '2026-12-23', '2026-12-22'].map(day)},
    'research_meta.json': [{id: 'r', date: '2026-12-23', source_kind: 'line'}],
    'business_reports.json': {items: [day('2026-12-22')]}, 'business_reports_ai.json': {items: []}
  };
  const preview = recentReports(sources, reportDates());
  assert.equal(preview.since, '2026-12-23');
  assert.deepEqual([preview.reports.items.length, preview.research.length, preview.business.items.length], [2, 1, 0]);
  assert.equal(recentReports({...sources, 'reports.json': undefined}, reportDates()), null);
});
