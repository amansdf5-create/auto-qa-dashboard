# QA report: dashboard performance and Parameter Summary tab

**Date:** 1 December 2026
**Build:** latest GitHub code (commit 295049c) plus the Parameter Summary tab in this bundle
**Result:** 59 of 59 automated tests pass. Every API answers under 10 ms at the median once logged in, apart from the dump upload (213 ms for the 5.4 MB sample) and the agent breakdown (12 ms). Front-end tabs render in 29 to 89 ms.

## How this was measured

| Item | Detail |
|---|---|
| Machine | Cloud sandbox, Intel Xeon 2.3 GHz, 2 cores, Node 22.23 |
| Server | The dashboard server running locally on port 5055 with the committed cache (14 segments) |
| Network | Local, so these times are server and browser processing only. On Render add the network round trip from India (typically 150 to 300 ms per request) and the wake-up time after the free plan sleeps (30 to 60 s) |
| Dump file | Your sample `qa_export_summary_32.csv` (5,581 calls, 47 columns, 5.4 MB) |
| Front-end | Headless Chromium, 1440 x 1000, median of 3 runs |
| Repeats | APIs: median (p50) and 95th percentile (p95) of 15 calls; uploads: 5 calls |

**Limits of this test, to rerun on your side:**
1. Express, multer and SheetJS could not be installed in the sandbox (package downloads are blocked), so the server ran with small stand-ins for Express and the Excel reader. The CSV path, which your export uses, is fully real. Run `npm install`, `npm test` and `node scripts/bench-api.js` once to confirm.
2. Excel (.xlsx) uploads were not timed for the same reason. `node scripts/bench-dump.js` measures them automatically when SheetJS is installed.
3. Tailwind, the icons and the fonts load from public CDNs, which the sandbox cannot reach, so page load times exclude them and the look of the new tab must be checked in a normal browser.

## 1. API response times

Targets: reads under 100 ms, upload of a typical export under 1 s (server side).

| Endpoint | p50 ms | p95 ms | Max ms | Response | Server-Timing | Verdict |
|---|---|---|---|---|---|---|
| GET /api/health (first call, includes Render wake-up if asleep) | 34.2 | - | - | - | - | Pass |
| GET /api/health | 1.1 | 5.6 | 5.6 | 0 KB | - | Pass |
| GET / (page) | 1.5 | 8.5 | 8.5 | 81.4 KB | - | Pass |
| GET /app.js | 1.5 | 5.2 | 5.2 | 117 KB | - | Pass |
| POST /api/auth/login | 3.3 | - | - | - | - | Pass |
| GET /api/auth/me | 1.1 | 8.0 | 8.0 | 0.1 KB | - | Pass |
| GET /api/segments | 1.0 | 1.2 | 1.2 | 5.5 KB | - | Pass |
| GET /api/segment/pc-male/full | 7.3 | 46.3 | 46.3 | 1734.7 KB | - | Pass |
| GET /api/live-sheet/status | 0.5 | 1.5 | 1.5 | 0.9 KB | - | Pass |
| GET /api/pipeline/config | 0.4 | 0.5 | 0.5 | 0.5 KB | - | Pass |
| GET /api/pipeline/data?segment=pc-male | 3.2 | 37.5 | 37.5 | 211.9 KB | - | Pass |
| GET /api/call/:segment/:callId | 0.7 | 18.5 | 18.5 | 7.8 KB | - | Pass |
| POST /api/dump/upload (5.4 MB) | 213 | 242 | 242 | 20.5 KB | parse 32 ms, analyze 134 ms, summarize 16 ms | Pass |
| GET /api/dump/:id/summary | 2.8 | 6.5 | 6.5 | 11.9 KB | summarize 1 ms | Pass |
| GET /api/dump/:id/summary?groupBy=agent | 11.8 | 32.8 | 32.8 | 345.9 KB | summarize 3 ms | Pass |
| GET /api/dump/:id/summary?groupBy=week&from&to | 2.6 | 23.3 | 23.3 | 13.5 KB | summarize 1 ms | Pass |
| GET /api/dump/:id/export.csv | 2.4 | 3.0 | 3.0 | 3.8 KB | - | Pass |
| DELETE /api/dump/:id | 0.8 | - | - | - | - | Pass |

Notes:
- Response sizes are after decompression. Over the network, gzip (added in this bundle) cuts the PC Male data payload from 1,734 KB to 81 KB (95% smaller), `app.js` from 117 KB to 27 KB and the page from 81 KB to 14 KB.
- `GET /api/segments` went from 30 ms to about 1 ms (cached until the data changes). `GET /api/segment/:id/full` went from 27 to 40 ms to 7 ms (serialised and gzipped once per data version).
- The p95 values of 30 to 50 ms on a few reads are single slow calls (most likely memory clean-up after the upload runs); medians are the representative number.

## 2. Back-end processing (dump engine)

Your sample, median of 7 runs: read 41.6 ms, analyse 143.3 ms, summary 1.8 ms, breakdown by agent 6.2 ms.

Generated files of different shapes and sizes (one run each, `node --expose-gc scripts/bench-dump.js`):

| Case | File MB | Calls | Parameters | Read ms | Analyse ms | Summary ms | Filtered ms | By agent ms | By week ms | Peak heap MB |
|---|---|---|---|---|---|---|---|---|---|---|
| Auto QA export, 5,600 calls x 35 parameters (like qa_export_summary) | 5 | 5,600 | 35 | 27.1 | 144 | 12.1 | 0.8 | 21.5 | 26.2 | 17.4 |
| Auto QA export, 50,000 calls x 35 parameters | 44.7 | 50,000 | 35 | 220 | 978 | 24.7 | 6.8 | 44.6 | 21.2 | 138.2 |
| Wide, 1,000 calls x 40 parameters | 0.3 | 1,000 | 40 | 9.1 | 73.0 | 0.1 | 0.1 | 2.5 | 1.8 | 14.6 |
| Wide, 10,000 calls x 40 parameters | 2.6 | 10,000 | 40 | 24.4 | 126 | 9.3 | 0.7 | 15.6 | 2.2 | 23.5 |
| Wide, 10,000 calls x 20 parameters x 3 sub-parameters | 3.6 | 10,000 | 20 | 34.9 | 182 | 5.1 | 0.7 | 8.5 | 6.3 | 27.6 |
| Wide, 50,000 calls x 40 parameters | 12.9 | 50,000 | 40 | 96.5 | 494 | 17.6 | 3.6 | 39.9 | 11.4 | 119.7 |
| Wide, 100,000 calls x 40 parameters | 25.8 | 1,00,000 | 40 | 287 | 896 | 23.8 | 3.6 | 17.2 | 23.0 | 213.1 |
| Long, 5,000 calls x 30 parameters (150,000 rows) | 7.5 | 5,000 | 30 | 59.8 | 365 | 3.5 | 0.6 | 6.4 | 9.0 | 65.4 |
| JSON output, 5,000 calls x 20 parameters | 15.5 | 5,000 | 20 | 351 | 542 | 3.0 | 0.4 | 4.8 | 4.8 | 189.7 |

Reading the table:
- A full month of one template (about 5,600 calls) is read and analysed in about 0.2 s. After that, every filter or breakdown takes 1 to 45 ms because it reuses the stored arrays.
- Memory while a file is analysed: about 3 MB of heap per MB of file for the Auto QA export (a 20 MB export peaks near 60 MB), about 9 MB per MB for short-cell files (near 190 MB at 20 MB) and about 12 MB per MB for JSON-output files. The server runs with a 260 MB heap, so the upload limit is 20 MB, stored analyses are capped at 60 MB in total, and JSON-output files should be kept under 10 MB.
- The 44.7 MB and 25.8 MB cases are above the upload limit and are shown only to size the limit.

## 3. Front-end times (headless Chromium, median of 3)

| Step | ms | Verdict |
|---|---|---|
| Server first byte for the page | 5.9 | Pass |
| DOM ready | 89.2 | Pass |
| Page fully loaded (CDNs excluded) | 91.6 | Pass |
| Login screen shown | 127 | Pass |
| Login to dashboard with numbers | 69.0 | Pass |
| Open Accuracy (Vertical) | 47.3 | Pass |
| Open Call Explorer | 28.7 | Pass |
| Open Auditors Hub | 32.3 | Pass |
| Open Accuracy Pipeline (first paint) | 88.9 | Pass |
| Accuracy Pipeline tables filled | 95.0 | Pass |
| Open Parameter Summary | 28.6 | Pass |
| Back to Dashboard | 32.1 | Pass |
| Switch segment (PC Male to PC Female, includes data load) | 88.4 | Pass |
| Upload sample to results on screen (5.4 MB) | 323 | Pass |
| of which server read / analyse / summary | 46.6 / 158 / 16.3 | Pass |
| Break down by agent (562 agents, includes 120 ms input delay) | 284 | Pass |
| Switch count level to sub-parameter checks | 189 | Pass |
| Search parameters | 29.0 | Pass |

No JavaScript errors were raised in any run.

## 4. Functional checks on your sample

The engine's counts were checked against an independent Python calculation of the same rule for all 35 parameters: **0 mismatches**, for both call-level verdicts and sub-parameter check totals.

| Check | Result |
|---|---|
| Layout detected | Auto QA export (score / P / F / NA per parameter) |
| Columns detected | call_id, evaluated_at (India date), agent_name, group_code (template), qa_score, is_critical_fail |
| Parameters | 35 (evaluation_id, customer_name, status and the other metadata columns are excluded) |
| Calls | 5,581, dated 1 to 30 November 2026, none undated |
| Overall, calls | Pass 51.8%, Fail 12.6%, NA 35.6% (189,754 verdicts) |
| Overall, sub-parameter checks | Pass 29.0%, Fail 5.5%, NA 65.5% (491,102 checks) |
| Average qa_score / critical fail | 22.92 / 75.2% (4,199 calls) |
| Progress Update - Weight | 286 calls, all Null (every cell is 0P / 0F / 0NA); empty cells are not counted |
| Example: Call Opening | Calls: Pass 4,339, Fail 1,186, NA 56. Checks: Pass 26,311, Fail 1,207, NA 387 |
| Example: Objection Handling | Calls: Pass 2,740, Fail 1,929, NA 912 (Fail 34.6% of evaluated) |

## 5. Security and privacy checks

| Check | Result |
|---|---|
| Upload without login | 401 |
| Upload from another site | 403 (same-origin check) |
| Another session reading my analysis | 404 |
| File written to disk | No (parsed in memory, never saved) |
| Session readable by page scripts | No (`document.cookie` empty; nothing in localStorage or sessionStorage) |
| Text from the file shown on the page | Escaped |
| Bad files (no parameter columns, binary, empty) | Clear 400 error, server keeps running |

## 6. Automated tests

| Suite | Tests | Result |
|---|---|---|
| tests/dump.test.js (new) | 12 | Pass |
| tests/api.test.js (5 new dump tests) | 19 | Pass |
| tests/rules.test.js, sheetParser.test.js, pipeline.test.js, auth.test.js | 28 | Pass |
| **Total** | **59** | **Pass** |

## 7. Open items

1. Confirm the timings on Render with `BASE_URL=https://auto-qa-dashboard.onrender.com PASSWORD=<viewer password> DUMP=<export.csv> node scripts/bench-api.js`.
2. Check the new tab visually in a browser.
3. Decide whether only admins should be allowed to upload dumps (currently any logged-in user can).
4. The sample file contains customer names and agent emails. It is not included in this bundle or used in the tests (the tests use made-up rows in the same format).

## Addendum: daily fail review emails (1 December 2026)

Environment: local Node 22, headless Chromium, sample export (13,000+ calls, 35 parameters), fake SMTP server in place of Gmail.

| Step | Time |
|---|---|
| computeReview, one day, all segments (server) | 12 ms |
| Preview request, server and client render | 20 ms (client measured), 47 ms click to rendered |
| Send 2 emails (SMTP, 77 calls each, about 67 KB per email) | 75 ms |

Checked on 29 November 2026, O3 Male: 179 calls; top 5 parameters Traya Referral Program 40.22%, App Reiteration 35.75%, Acknowledgment 32.96%, Objection Handling 32.96%, SOP Side effects and No results 32.40%; 154 failed calls split 77 and 77 between two test QAs. Matches an independent Python calculation exactly. No page errors.

Automated tests added: 11 unit tests (ranking, minimum evaluated calls, split, warnings, email escaping, MIME header injection, SMTP client against a fake server, JWT `sub` claim, QA list validation and environment fallback) and 3 API tests (admin only, QA list validation, preview to send to duplicate guard to log). Full suite: 72 passing.

Not tested here: real Gmail API delivery (needs the Workspace delegation step). Run one preview and send to yourself first after setup.
