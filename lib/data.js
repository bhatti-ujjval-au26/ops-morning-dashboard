'use strict';

// All data handling lives here as plain functions, so the local server,
// the Vercel functions and the tests all use the same logic.

const RAW = require('../data/service-usage.json');

const DAY = 24 * 60 * 60 * 1000;

// Attention rule, shown on the page as well:
// compare the last 7 days of the selected range with the 7 days before.
const RULE = {
  windowDays: 7,
  errorRateRelative: 0.25, // error rate up 25% or more...
  errorRateAbsolute: 0.0005, // ...and by at least 0.05 percentage points
  p95Relative: 0.15, // or median p95 up 15% or more
};

const normaliseService = (s) => String(s || '').trim().toLowerCase();

const addDays = (iso, n) => new Date(Date.parse(iso + 'T00:00:00Z') + n * DAY).toISOString().slice(0, 10);

function median(values) {
  const v = values.filter((x) => typeof x === 'number' && Number.isFinite(x)).sort((a, b) => a - b);
  if (!v.length) return null;
  const mid = Math.floor(v.length / 2);
  return v.length % 2 ? v[mid] : (v[mid - 1] + v[mid]) / 2;
}

const rowKey = (r) => `${r.date}|${r.service}`;
const sameRow = (a, b) => ['date', 'service', 'region', 'requests', 'errors', 'p95_ms', 'cost_usd'].every((k) => a[k] === b[k]);

/**
 * Clean the raw rows. Returns { rows, issues } where every fix is listed in
 * `issues` so the page and the README can say exactly what was changed.
 */
function clean(raw) {
  const issues = [];
  const note = (type, detail) => issues.push({ type, detail });

  // 1. Normalise service names ("Payments-API" -> "payments-api").
  let rows = raw.map((r, i) => {
    const service = normaliseService(r.service);
    return { ...r, service, _index: i, _originalService: r.service };
  });

  // 2. Exact duplicates: keep the first copy.
  const seen = new Map();
  const deduped = [];
  for (const r of rows) {
    const k = rowKey(r);
    const prev = seen.get(k);
    if (prev && sameRow(prev, r)) {
      note('duplicate', `${r.service} ${r.date}: the same row appears twice; kept one copy.`);
      continue;
    }
    if (!prev) seen.set(k, r);
    deduped.push(r);
  }
  rows = deduped;

  // 3. A row whose name only differs by case, on a date where that service
  //    already has a row, while another service is missing exactly that date.
  //    Reattribute it only when its region matches the gap service and its
  //    volume fits that service's normal range; otherwise drop it.
  const dates = [...new Set(rows.map((r) => r.date))].sort();
  const services = [...new Set(rows.map((r) => r.service))].sort();
  const byService = (s) => rows.filter((r) => r.service === s);
  const counts = new Map();
  for (const r of rows) counts.set(rowKey(r), (counts.get(rowKey(r)) || 0) + 1);

  for (const r of [...rows]) {
    if (counts.get(rowKey(r)) < 2 || r._originalService === r.service) continue;
    // Conflict: two different rows for the same service and day, one of them mis-cased.
    const gaps = services.filter((s) => s !== r.service && !byService(s).some((x) => x.date === r.date));
    const fit = gaps.find((s) => {
      const peers = byService(s);
      const med = median(peers.map((x) => x.requests));
      return peers[0] && peers[0].region === r.region && r.requests > med * 0.7 && r.requests < med * 1.3;
    });
    if (fit) {
      note('mislabelled', `${r.date}: a row labelled "${r._originalService}" clashes with the real ${r.service} row, and its volume (${r.requests.toLocaleString('en-US')} requests, p95 ${r.p95_ms} ms) matches ${fit}, which has no row that day. Moved it to ${fit}.`);
      r.service = fit;
    } else {
      note('conflict', `${r.date}: a second, different "${r._originalService}" row clashes with ${r.service}; dropped it.`);
      rows = rows.filter((x) => x !== r);
    }
    counts.set(`${r.date}|${normaliseService(r._originalService)}`, 1);
  }
  for (const r of rows) {
    if (r._originalService !== r.service && normaliseService(r._originalService) === r.service) {
      note('service-name', `${r.date}: service name "${r._originalService}" normalised to "${r.service}".`);
    }
  }

  // 4. Field-level problems: keep the row, but mark the bad value as unusable.
  for (const r of rows) {
    if (r.p95_ms === null || r.p95_ms === undefined || !Number.isFinite(r.p95_ms)) {
      note('missing-p95', `${r.service} ${r.date}: p95 is missing; row kept for requests/errors/cost, left out of latency.`);
      r.p95_ms = null;
    }
    if (typeof r.cost_usd !== 'number' || r.cost_usd < 0) {
      note('negative-cost', `${r.service} ${r.date}: cost is ${r.cost_usd} USD (negative); left out of cost totals.`);
      r.cost_usd = null;
    }
    if (!(r.requests > 0) || r.errors < 0 || r.errors > r.requests) {
      note('bad-counts', `${r.service} ${r.date}: requests/errors look impossible; row dropped.`);
      r._drop = true;
    }
  }
  rows = rows.filter((r) => !r._drop);

  // 5. Gaps that remain: report them, never invent data.
  for (const s of [...new Set(rows.map((r) => r.service))]) {
    const have = new Set(byServiceOf(rows, s).map((r) => r.date));
    const missing = dates.filter((d) => !have.has(d));
    if (missing.length) note('missing-day', `${s}: no data for ${missing.join(', ')}.`);
  }

  rows = rows
    .map(({ _index, _originalService, _drop, ...r }) => r)
    .sort((a, b) => (a.date === b.date ? a.service.localeCompare(b.service) : a.date.localeCompare(b.date)));
  return { rows, issues };
}

const byServiceOf = (rows, s) => rows.filter((r) => r.service === s);

function filterRows(rows, { service, from, to, q } = {}) {
  const svc = normaliseService(service);
  const query = String(q || '').trim().toLowerCase();
  return rows.filter(
    (r) =>
      (!svc || svc === 'all' || r.service === svc) &&
      (!from || r.date >= from) &&
      (!to || r.date <= to) &&
      (!query || r.service.includes(query) || r.region.toLowerCase().includes(query))
  );
}

function stats(rows) {
  const requests = rows.reduce((a, r) => a + r.requests, 0);
  const errors = rows.reduce((a, r) => a + r.errors, 0);
  const costRows = rows.filter((r) => r.cost_usd !== null);
  return {
    days: new Set(rows.map((r) => r.date)).size,
    requests,
    errors,
    errorRate: requests ? errors / requests : null,
    p95: median(rows.map((r) => r.p95_ms)),
    cost: costRows.length ? Math.round(costRows.reduce((a, r) => a + r.cost_usd, 0) * 100) / 100 : null,
  };
}

const change = (now, before) => (now === null || before === null || before === 0 ? null : (now - before) / before);

/** Last N days of a range vs the N days before them. */
function windows(rows, endDate, days = RULE.windowDays) {
  const lastFrom = addDays(endDate, -(days - 1));
  const prevTo = addDays(lastFrom, -1);
  const prevFrom = addDays(prevTo, -(days - 1));
  return {
    last: rows.filter((r) => r.date >= lastFrom && r.date <= endDate),
    prev: rows.filter((r) => r.date >= prevFrom && r.date <= prevTo),
    lastFrom,
    prevFrom,
    prevTo,
  };
}

/** Apply the attention rule to one service's rows. */
function assess(rows, endDate) {
  const w = windows(rows, endDate);
  const a = stats(w.last);
  const b = stats(w.prev);
  const errChange = change(a.errorRate, b.errorRate);
  const p95Change = change(a.p95, b.p95);
  const reasons = [];
  if (errChange !== null && errChange >= RULE.errorRateRelative && a.errorRate - b.errorRate >= RULE.errorRateAbsolute) {
    reasons.push(`error rate ${(b.errorRate * 100).toFixed(2)}% → ${(a.errorRate * 100).toFixed(2)}%`);
  }
  if (p95Change !== null && p95Change >= RULE.p95Relative) {
    reasons.push(`p95 ${Math.round(b.p95)} → ${Math.round(a.p95)} ms`);
  }
  // When did it start? Walk back from the end while each day stays clearly
  // above the baseline (everything before the 14-day comparison window).
  let since = null;
  if (reasons.length) {
    const base = stats(rows.filter((r) => r.date < w.prevFrom));
    const daysDesc = [...new Set(rows.map((r) => r.date))].filter((d) => d <= endDate).sort().reverse();
    for (const d of daysDesc) {
      const day = stats(rows.filter((r) => r.date === d));
      const worse = (base.errorRate && day.errorRate > base.errorRate * 1.25) || (base.p95 && day.p95 > base.p95 * 1.25);
      if (!worse) break;
      since = d;
    }
  }
  return { last: a, prev: b, errChange, p95Change, reasons, since, flagged: reasons.length > 0 && w.prev.length > 0 };
}

function summarize(allRows, issues, { service, from, to, q } = {}) {
  const dates = allRows.map((r) => r.date).sort();
  const start = from || dates[0];
  const end = to || dates[dates.length - 1];
  const inRange = filterRows(allRows, { from: start, to: end, q });
  const selected = filterRows(inRange, { service });

  // Headline numbers for the selection, with change vs the previous 7 days.
  const total = stats(selected);
  const trend = assess(selected, end);

  // Per-service table and attention list (all services in the date range + search).
  const services = [...new Set(inRange.map((r) => r.service))].sort();
  const table = services.map((s) => {
    const rows = byServiceOf(inRange, s);
    const t = assess(rows, end);
    return { service: s, region: rows[0].region, ...stats(rows), errChange: t.errChange, p95Change: t.p95Change, flagged: t.flagged, reasons: t.reasons, since: t.since };
  });

  const severity = (x) => Math.max(x.errChange || 0, x.p95Change || 0);
  const attention = table.filter((x) => x.flagged).sort((a, b) => severity(b) - severity(a)).map(({ service, reasons, errChange, p95Change, since }) => ({ service, reasons, errChange, p95Change, since }));

  // Daily series for the chart.
  const daily = [...new Set(selected.map((r) => r.date))].sort().map((d) => {
    const s = stats(selected.filter((r) => r.date === d));
    return { date: d, errorRate: s.errorRate, p95: s.p95, requests: s.requests };
  });

  return {
    range: { from: start, to: end, last7: [addDays(end, -6), end], previous7: [addDays(end, -13), addDays(end, -7)] },
    selection: service && normaliseService(service) !== 'all' ? normaliseService(service) : 'all',
    headline: {
      errorRate: total.errorRate,
      errorRateLast7: trend.last.errorRate,
      errorRateChange: trend.errChange,
      p95: total.p95,
      p95Last7: trend.last.p95,
      p95Change: trend.p95Change,
      cost: total.cost,
      costLast7: trend.last.cost,
      costChange: change(trend.last.cost, trend.prev.cost),
      requests: total.requests,
    },
    attention,
    rule: `Flagged when, over the last 7 days of the range vs the 7 days before, error rate rose ≥${RULE.errorRateRelative * 100}% (and by ≥${RULE.errorRateAbsolute * 100} points) or median p95 rose ≥${RULE.p95Relative * 100}%.`,
    services: table,
    daily,
    dataQuality: issues,
  };
}

// Clean once per process.
let cache;
function load() {
  if (!cache) cache = clean(RAW);
  return cache;
}

module.exports = { RULE, normaliseService, median, clean, filterRows, stats, assess, summarize, load, addDays };
