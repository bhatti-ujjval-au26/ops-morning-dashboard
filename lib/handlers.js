'use strict';

// One set of request handlers, used by server.js locally and by the
// Vercel functions in api/ when deployed.
const { load, filterRows, summarize } = require('./data');

const DATE = /^\d{4}-\d{2}-\d{2}$/;

function params(searchParams) {
  const p = Object.fromEntries(['service', 'from', 'to', 'q'].map((k) => [k, (searchParams.get(k) || '').trim()]));
  for (const k of ['from', 'to']) {
    if (p[k] && !DATE.test(p[k])) throw Object.assign(new Error(`"${k}" must be a date like 2026-10-01`), { status: 400 });
  }
  if (p.from && p.to && p.from > p.to) throw Object.assign(new Error('"from" must be on or before "to"'), { status: 400 });
  if (p.q.length > 100) p.q = p.q.slice(0, 100);
  return p;
}

const routes = {
  '/api/services': () => {
    const { rows } = load();
    return [...new Set(rows.map((r) => r.service))].sort();
  },
  '/api/usage': (sp) => {
    const { rows } = load();
    return filterRows(rows, params(sp));
  },
  '/api/summary': (sp) => {
    const { rows, issues } = load();
    return summarize(rows, issues, params(sp));
  },
};

function handle(pathname, searchParams) {
  const route = routes[pathname.replace(/\/$/, '')];
  if (!route) return { status: 404, body: { error: 'Not found' } };
  try {
    return { status: 200, body: route(searchParams) };
  } catch (e) {
    return { status: e.status || 500, body: { error: e.status ? e.message : 'Server error' } };
  }
}

// (req, res) adapter for both Node's http server and Vercel functions.
function nodeHandler(req, res) {
  const url = new URL(req.url, 'http://localhost');
  const { status, body } = handle(url.pathname, url.searchParams);
  res.statusCode = status;
  res.setHeader('Content-Type', 'application/json; charset=utf-8');
  res.setHeader('Cache-Control', 'no-store');
  res.end(JSON.stringify(body));
}

module.exports = { handle, nodeHandler, params };
