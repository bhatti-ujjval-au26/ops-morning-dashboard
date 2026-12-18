# Ops morning dashboard

The page an operations lead opens first: 30 days of usage data for 8 services, cleaned, summarised, and with the one thing that needs attention at the top.

**Live:** https://id8nxt-ops-dashboard-one.vercel.app

## Run it

```bash
npm start        # http://localhost:3000  (Node 18+, no npm install needed)
npm test         # 13 tests for the data handling and the API
```

There are no dependencies: Node's built-in `http` server, plain HTML/CSS/JS, and `node:test`.

## What the page shows, and why

The lead has ten minutes, so the page answers "is anything wrong, and where?" before anything else:

1. **Needs attention.** Services that got clearly worse in the last 7 days compared with the 7 days before, worst first, with the day it started. With the full range, it flags **search**: its error rate went from 0.84% to 2.70% and its median p95 from 264 ms to 1102 ms. It has got worse every day since 21 Oct. The rule is printed on the page:
   > error rate up ≥25% (and by ≥0.05 points) **or** median p95 up ≥15%, last 7 days vs the 7 before.
2. **Three numbers** for the current selection, each with its change against the 7 days before:
   - error rate
   - p95 latency (median of the daily p95s)
   - cost
3. **Daily error-rate chart.** Days above 1.5× the median day are red.
4. **Service table:** requests, error rate, p95 and cost, with 7-day trend arrows. Clicking a row focuses the page on that service.
5. **Filters:** service, from/to dates and a search box (matches service or region). They are kept in the URL, so a view can be shared.
6. **Data quality:** every fix made to the raw data, listed on the page.

All numbers come from the API, so the page only renders.

## API

| Endpoint | Query | Returns |
|---|---|---|
| `GET /api/services` | none | service names |
| `GET /api/usage` | `service`, `from`, `to`, `q` | cleaned rows |
| `GET /api/summary` | `service`, `from`, `to`, `q` | headline numbers, attention list, per-service table, daily series, `dataQuality` |

Dates must be `YYYY-MM-DD`, and `from` must not be after `to`. Bad input returns a 400 with a message.

## Data issues found and how each is handled

| Issue | In this file | What I did |
|---|---|---|
| Exact duplicate row | payments-api, 12 Oct, twice | Kept one copy |
| Service name in a different case | `Payments-API`, 19 Oct | Normalised names (trim + lowercase) |
| That `Payments-API` row clashes with the real payments-api row for 19 Oct | 1 row | Its numbers (588k requests, p95 46 ms, ap-south-1) match **web-gateway**, the only service with no row that day. payments-api normally has about 90k requests. So I moved it to web-gateway and say so on the page. If a clashing row fitted no gap, it would be dropped, not guessed (there's a test for that). |
| Missing p95 | media-resize 5 Oct, auth-api 15 Oct | Kept the row for requests, errors and cost; left it out of latency |
| Negative cost | search 9 Oct, −130.28 USD | Treated as invalid and left out of cost totals (it may be a refund or credit, but it shouldn't hide a day's spend) |
| Days still missing after the fixes | none | Gaps would be listed, never filled in |

After cleaning: 240 rows, 8 services × 30 days.

## Project layout

```
lib/data.js       cleaning + aggregation (pure functions, all the logic)
lib/handlers.js   API routes + input validation, shared by both servers
server.js         local server: API + static files
api/*.js          the same handlers as Vercel functions (for the live link)
public/           the page (no framework, inline SVG chart)
test/             node:test tests: cleaning rules, attention rule, filters, API validation, real dataset
```

## How I built it

I built this with Claude Code as my coding agent:
- I profiled the data first, which is how I found the duplicate and the mislabelled row.
- Then I wrote the cleaning rules and tests, and checked every number against the raw file.
- I checked the page in a browser on desktop and at phone width. That found and fixed a layout overflow and a Focus button that toggled off by mistake.

## One thing I'd change with more time

Compare each service with its own normal range (for example, a rolling median plus spread per day of the week) instead of fixed thresholds. Then a noisy service like reports doesn't need the same rule as a steady one like web-gateway, and the page could say how unusual a day is, not just that it's worse.
