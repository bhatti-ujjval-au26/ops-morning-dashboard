'use strict';

const $ = (id) => document.getElementById(id);
const form = $('filters');

const esc = (s) => String(s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const pct = (x, d = 2) => (x === null || x === undefined ? '—' : `${(x * 100).toFixed(d)}%`);
const ms = (x) => (x === null || x === undefined ? '—' : `${Math.round(x)} ms`);
const usd = (x) => (x === null || x === undefined ? '—' : `$${x.toLocaleString('en-US', { maximumFractionDigits: 0 })}`);
const int = (x) => (x === null || x === undefined ? '—' : x.toLocaleString('en-US'));
const fmtDate = (iso) => new Date(iso + 'T00:00:00Z').toLocaleDateString('en-GB', { day: 'numeric', month: 'short', timeZone: 'UTC' });

// For error rate and latency, up is bad. For cost, up is just "higher".
function delta(change, upIsBad = true) {
  if (change === null || change === undefined) return '<span class="muted">no comparison</span>';
  const up = change > 0;
  const cls = Math.abs(change) < 0.05 ? 'muted' : up === upIsBad ? 'up-bad' : 'down-good';
  return `<span class="${cls}">${up ? '▲' : '▼'} ${Math.abs(change * 100).toFixed(0)}%</span> <span class="muted">last 7 days vs 7 before</span>`;
}

function arrow(change) {
  if (change === null || change === undefined || Math.abs(change) < 0.05) return '<span class="arrow muted">→</span>';
  return change > 0 ? '<span class="arrow up-bad">▲</span>' : '<span class="arrow down-good">▼</span>';
}

function readFilters() {
  const fd = new FormData(form);
  const p = new URLSearchParams();
  for (const [k, v] of fd) if (v && !(k === 'service' && v === 'all')) p.set(k, v);
  return p;
}

let timer;
function refreshSoon() {
  clearTimeout(timer);
  timer = setTimeout(refresh, 200);
}

async function getJSON(url) {
  const res = await fetch(url);
  const body = await res.json();
  if (!res.ok) throw new Error(body.error || `Request failed (${res.status})`);
  return body;
}

async function refresh() {
  const p = readFilters();
  history.replaceState(null, '', p.toString() ? `?${p}` : location.pathname);
  try {
    const data = await getJSON(`/api/summary?${p}`);
    $('error').hidden = true;
    render(data);
  } catch (e) {
    $('error').textContent = e.message;
    $('error').hidden = false;
  }
}

function render(d) {
  const h = d.headline;
  const who = d.selection === 'all' ? 'All services' : d.selection;
  $('range-label').textContent = `${who} · ${fmtDate(d.range.from)} – ${fmtDate(d.range.to)} · ${int(h.requests)} requests`;

  // What needs attention, first.
  const att = $('attention');
  att.classList.toggle('has-items', d.attention.length > 0);
  att.innerHTML = d.attention.length
    ? `<h2>Needs attention (${d.attention.length})</h2><ul>${d.attention
        .map((a) => `<li><strong>${esc(a.service)}</strong>: ${a.reasons.map(esc).join(', ')}${a.since ? ` · worse every day since ${fmtDate(a.since)}` : ''} <button type="button" data-svc="${esc(a.service)}">Focus</button></li>`)
        .join('')}</ul><p class="rule">${esc(d.rule)}</p>`
    : `<h2>Nothing needs attention</h2><p class="rule">${esc(d.rule)}</p>`;

  $('card-err').innerHTML = `<div class="label">Error rate · last 7 days</div><div class="value">${pct(h.errorRateLast7)}</div><div class="delta">${delta(h.errorRateChange)}</div><div class="small muted">Whole range: ${pct(h.errorRate)}</div>`;
  $('card-p95').innerHTML = `<div class="label">p95 latency · median day, last 7 days</div><div class="value">${ms(h.p95Last7)}</div><div class="delta">${delta(h.p95Change)}</div><div class="small muted">Whole range: ${ms(h.p95)}</div>`;
  $('card-cost').innerHTML = `<div class="label">Cost · last 7 days</div><div class="value">${usd(h.costLast7)}</div><div class="delta">${delta(h.costChange, true)}</div><div class="small muted">Whole range: ${usd(h.cost)}</div>`;

  $('chart-title').textContent = `Daily error rate · ${who}`;
  $('chart').innerHTML = chart(d.daily);

  const sel = d.selection;
  $('rows').innerHTML = d.services.length
    ? d.services
        .map(
          (s) => `<tr data-svc="${esc(s.service)}" class="${s.flagged ? 'flagged' : ''} ${s.service === sel ? 'selected' : ''}" tabindex="0">
        <td><strong>${esc(s.service)}</strong></td>
        <td class="muted">${esc(s.region)}</td>
        <td class="num">${int(s.requests)}</td>
        <td class="num">${pct(s.errorRate)}${arrow(s.errChange)}</td>
        <td class="num">${ms(s.p95)}${arrow(s.p95Change)}</td>
        <td class="num">${usd(s.cost)}</td></tr>`
        )
        .join('')
    : '<tr><td colspan="6" class="muted">No services match these filters.</td></tr>';

  $('dq-count').textContent = `${d.dataQuality.length} fixes applied to the raw data`;
  $('dq').innerHTML = d.dataQuality.map((i) => `<li><span class="tag">${esc(i.type)}</span>${esc(i.detail)}</li>`).join('');
}

// Inline SVG bar chart; bars above 1.5x the median day are drawn red.
function chart(daily) {
  const pts = daily.filter((x) => x.errorRate !== null);
  if (!pts.length) return '<p class="muted">No data for this selection.</p>';
  const W = 900, H = 220, L = 44, B = 22, T = 8;
  const max = Math.max(...pts.map((p) => p.errorRate)) * 1.1;
  const sorted = pts.map((p) => p.errorRate).sort((a, b) => a - b);
  const med = sorted[Math.floor(sorted.length / 2)];
  const bw = (W - L) / pts.length;
  const y = (v) => T + (H - T - B) * (1 - v / max);
  const grid = [0, 0.5, 1].map((f) => {
    const v = max * f;
    return `<line class="gridline" x1="${L}" x2="${W}" y1="${y(v)}" y2="${y(v)}"/><text x="${L - 6}" y="${y(v) + 3}" text-anchor="end">${(v * 100).toFixed(1)}%</text>`;
  });
  const bars = pts.map((p, i) => {
    const x = L + i * bw + 1;
    const hot = p.errorRate > med * 1.5;
    const label = i % Math.ceil(pts.length / 10) === 0 ? `<text x="${x + bw / 2}" y="${H - 6}" text-anchor="middle">${fmtDate(p.date)}</text>` : '';
    return `<rect class="bar ${hot ? 'hot' : ''}" x="${x}" y="${y(p.errorRate)}" width="${Math.max(bw - 2, 1)}" height="${H - B - y(p.errorRate)}"><title>${fmtDate(p.date)}: ${pct(p.errorRate)} errors · p95 ${ms(p.p95)} · ${int(p.requests)} requests</title></rect>${label}`;
  });
  return `<svg viewBox="0 0 ${W} ${H}" preserveAspectRatio="none" role="img" aria-label="Daily error rate">${grid.join('')}${bars.join('')}</svg>`;
}

// Table rows toggle the focus; the attention panel's button always focuses.
function focusService(svc, toggle) {
  $('service').value = toggle && $('service').value === svc ? 'all' : svc;
  refresh();
  window.scrollTo({ top: 0, behavior: 'smooth' });
}

document.addEventListener('click', (e) => {
  const el = e.target.closest('[data-svc]');
  if (el) focusService(el.dataset.svc, el.tagName === 'TR');
});
document.addEventListener('keydown', (e) => {
  const el = e.target.closest && e.target.closest('tr[data-svc]');
  if (el && (e.key === 'Enter' || e.key === ' ')) {
    e.preventDefault();
    focusService(el.dataset.svc, true);
  }
});
form.addEventListener('input', refreshSoon);
form.addEventListener('submit', (e) => e.preventDefault());
$('reset').addEventListener('click', () => {
  form.reset();
  refresh();
});

(async function init() {
  try {
    const services = await getJSON('/api/services');
    $('service').insertAdjacentHTML('beforeend', services.map((s) => `<option value="${esc(s)}">${esc(s)}</option>`).join(''));
    const usage = await getJSON('/api/usage');
    const dates = usage.map((r) => r.date).sort();
    for (const id of ['from', 'to']) {
      $(id).min = dates[0];
      $(id).max = dates[dates.length - 1];
    }
    // Restore filters from the URL so a view can be shared.
    const p = new URLSearchParams(location.search);
    for (const k of ['service', 'from', 'to', 'q']) if (p.get(k)) $(k).value = p.get(k);
  } catch (e) {
    $('error').textContent = e.message;
    $('error').hidden = false;
  }
  refresh();
})();
