const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const fresh = require('../assets/js/market-freshness.js');

test('the market feed uses the same freshness helpers as the page', () => {
  const page = fs.readFileSync(require.resolve('../assets/js/market-freshness.js'), 'utf8');
  const feed = fs.readFileSync(require.resolve('../supabase/functions/market-feed/freshness.js'), 'utf8');
  assert.equal(page, feed);
});

const NOW = new Date('2026-12-17T18:00:00Z');

test('omits the hardcoded June pending-sales print', () => {
  const rate = { label: 'Pending sales', value: '-5.4%', note: 'June, month over month', dir: 'down' };
  assert.equal(fresh.showStripRate(rate, NOW), false);
});

test('omits the undated NAHB snapshot', () => {
  const rate = { label: 'NAHB builder index', value: '34', note: 'lowest in ~a year', dir: 'down' };
  assert.equal(fresh.showStripRate(rate, NOW), false);
});

test('keeps a live mortgage rate that has no as-of date', () => {
  const rate = { label: '30-yr fixed', value: '7.15%', note: 'Freddie Mac (live)', dir: 'up' };
  assert.equal(fresh.showStripRate(rate, NOW), true);
});

test('hides a strip figure explicitly marked stale', () => {
  const rate = { label: 'Pending sales', value: '-1.0%', note: 'December, month over month', as_of: '2026-12-15', stale: true };
  assert.equal(fresh.showStripRate(rate, NOW), false);
});

test('hides a figure the day it becomes older than 45 days and keeps the boundary day', () => {
  assert.equal(fresh.showStripRate({ label: 'Pending sales', value: '-1.0%', as_of: '2026-11-02' }, NOW), true);
  assert.equal(fresh.showStripRate({ label: 'Pending sales', value: '-1.0%', as_of: '2026-11-01' }, NOW), false);
});

test('builds the current pending-sales change from the latest two monthly observations', () => {
  const rate = fresh.pendingFromObservations([
    { date: '2026-10-01', value: 380828 },
    { date: '2026-11-01', value: 352945 }
  ], NOW);
  assert.equal(rate.value, '-7.3%');
  assert.equal(rate.as_of, '2026-11-30');
  assert.equal(rate.note, 'November, month over month');
  assert.equal(rate.dir, 'down');
  assert.equal(fresh.showStripRate(rate, NOW), true);
  assert.equal(fresh.periodLabel(rate, NOW), 'November');
});

test('drops pending sales when the latest month is older than 45 days', () => {
  const rate = fresh.pendingFromObservations([
    { date: '2026-05-01', value: 100 },
    { date: '2026-06-01', value: 94.6 }
  ], NOW);
  assert.equal(rate, null);
});

test('reads the NAHB headline and ignores later component sentences', () => {
  const html = '<p>Builder confidence in the market for newly built single-family homes fell one point to 24 in December. Current sales conditions fell two points to 26. The share of builders cutting prices fell to 42% in December.</p>';
  const rate = fresh.nahbFromText(html, NOW);
  assert.equal(rate.value, '24');
  assert.equal(rate.dir, 'down');
  assert.equal(rate.as_of, '2026-12-31');
  assert.equal(rate.note, 'December reading');
  assert.equal(fresh.showStripRate(rate, NOW), true);
  assert.equal(fresh.periodLabel(rate, NOW), 'December');
});

test('drops an NAHB reading whose month is older than 45 days', () => {
  const html = '<p>Builder confidence in the market for newly built single-family homes fell one point to 34 in June.</p>';
  assert.equal(fresh.nahbFromText(html, NOW), null);
});

test('accepts an unchanged NAHB reading', () => {
  const html = '<p>Builder confidence in the market for newly built single-family homes held steady at 37 in December.</p>';
  const rate = fresh.nahbFromText(html, NOW);
  assert.equal(rate.value, '37');
  assert.equal(rate.dir, 'flat');
});

test('hides a stale or undated DPA rate and labels a current one', () => {
  assert.equal(fresh.showDpa({ value: '7.00%', display: '~7.00%', as_of: '2026-09-23', stale: true, change: '+0.125' }, NOW), null);
  assert.equal(fresh.showDpa({ value: '7.00%', as_of: '2026-09-23', stale: false }, NOW), null);
  assert.equal(fresh.showDpa({ value: '6.50%', display: '~6.50%', stale: false }, NOW), null);
  assert.equal(fresh.showDpa({ value: '6.50%', display: '~6.50%', as_of: '2026-12-10', stale: true }, NOW), null);
  assert.deepEqual(fresh.showDpa({ value: '6.50%', display: '~6.50%', as_of: '2026-12-10', stale: false, change: '-0.125' }, NOW), {
    value: '~6.50%',
    change: '-0.125',
    asOfLabel: 'as of Dec 10, 2026'
  });
});
