'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { clean, filterRows, summarize, assess, median, load, addDays } = require('../lib/data');
const { handle } = require('../lib/handlers');

const row = (over = {}) => ({ date: '2026-10-01', service: 'svc-a', region: 'r1', requests: 1000, errors: 10, p95_ms: 100, cost_usd: 5, ...over });

// Build N days of steady data for a service.
function series(service, days, over = (i) => ({})) {
  return Array.from({ length: days }, (_, i) => row({ service, date: addDays('2026-10-01', i), ...over(i) }));
}

test('median handles odd, even, empty and null values', () => {
  assert.equal(median([3, 1, 2]), 2);
  assert.equal(median([4, 1, 3, 2]), 2.5);
  assert.equal(median([]), null);
  assert.equal(median([null, 5, null]), 5);
});

test('service names are normalised for case and spaces', () => {
  const { rows } = clean([row({ service: '  SVC-A ' }), row({ service: 'svc-b', date: '2026-10-02' })]);
  assert.deepEqual(rows.map((r) => r.service).sort(), ['svc-a', 'svc-b']);
});

test('exact duplicate rows are kept once and reported', () => {
  const { rows, issues } = clean([row(), row()]);
  assert.equal(rows.length, 1);
  assert.ok(issues.some((i) => i.type === 'duplicate'));
});

test('a mis-cased row that fills another service gap is reattributed', () => {
  const raw = [
    ...series('svc-a', 3),
    ...series('svc-b', 3, () => ({ requests: 50000 })).filter((r) => r.date !== '2026-10-02'),
    row({ service: 'SVC-A', date: '2026-10-02', requests: 51000 }),
  ];
  const { rows, issues } = clean(raw);
  const day2 = rows.filter((r) => r.date === '2026-10-02');
  assert.deepEqual(day2.map((r) => r.service).sort(), ['svc-a', 'svc-b']);
  assert.ok(issues.some((i) => i.type === 'mislabelled'));
  assert.ok(!issues.some((i) => i.type === 'missing-day'));
});

test('a clashing row that fits no gap is dropped, not guessed', () => {
  const { rows, issues } = clean([row(), row({ service: 'SVC-A', requests: 999999 })]);
  assert.equal(rows.length, 1);
  assert.equal(rows[0].requests, 1000);
  assert.ok(issues.some((i) => i.type === 'conflict'));
});

test('null p95 keeps the row but is left out of latency', () => {
  const { rows, issues } = clean([row({ p95_ms: null }), row({ date: '2026-10-02', p95_ms: 200 })]);
  assert.equal(rows.length, 2);
  assert.ok(issues.some((i) => i.type === 'missing-p95'));
  const s = summarize(rows, issues, {});
  assert.equal(s.headline.p95, 200);
  assert.equal(s.headline.requests, 2000);
});

test('negative cost is excluded from cost totals', () => {
  const { rows, issues } = clean([row({ cost_usd: -50 }), row({ date: '2026-10-02', cost_usd: 7 })]);
  assert.ok(issues.some((i) => i.type === 'negative-cost'));
  assert.equal(summarize(rows, issues, {}).headline.cost, 7);
});

test('missing days are reported, not invented', () => {
  const { rows, issues } = clean([...series('svc-a', 3), ...series('svc-b', 3).filter((r) => r.date !== '2026-10-02')]);
  assert.equal(rows.length, 5);
  assert.ok(issues.some((i) => i.type === 'missing-day' && i.detail.includes('svc-b') && i.detail.includes('2026-10-02')));
});

test('attention rule flags a service whose last week got worse', () => {
  const bad = series('svc-a', 21, (i) => (i >= 16 ? { errors: 40, p95_ms: 400 } : {}));
  const t = assess(bad, '2026-10-21');
  assert.equal(t.flagged, true);
  assert.equal(t.since, '2026-10-17');
});

test('attention rule ignores a stable service', () => {
  const ok = series('svc-a', 21, (i) => ({ errors: 10 + (i % 2), p95_ms: 100 + (i % 3) }));
  assert.equal(assess(ok, '2026-10-21').flagged, false);
});

test('filters by service, dates and search text', () => {
  const rows = [...series('auth-api', 5), ...series('search', 5, () => ({ region: 'ap-southeast-1' }))];
  assert.equal(filterRows(rows, { service: 'auth-api' }).length, 5);
  assert.equal(filterRows(rows, { from: '2026-10-02', to: '2026-10-03' }).length, 4);
  assert.equal(filterRows(rows, { q: 'southeast' }).length, 5);
});

test('real dataset: every issue found and search flagged', () => {
  const { rows, issues } = load();
  assert.equal(rows.length, 240); // 8 services x 30 days, after fixes
  const types = issues.map((i) => i.type);
  for (const t of ['duplicate', 'mislabelled', 'missing-p95', 'negative-cost']) assert.ok(types.includes(t), t);
  const s = summarize(rows, issues, {});
  assert.deepEqual(s.attention.map((a) => a.service), ['search']);
  assert.equal(s.attention[0].since, '2026-10-21');
});

test('API validates query parameters', () => {
  assert.equal(handle('/api/summary', new URLSearchParams('from=yesterday')).status, 400);
  assert.equal(handle('/api/summary', new URLSearchParams('from=2026-10-20&to=2026-10-10')).status, 400);
  assert.equal(handle('/api/nope', new URLSearchParams()).status, 404);
  assert.equal(handle('/api/summary', new URLSearchParams('service=search')).body.selection, 'search');
});
