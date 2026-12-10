# ADR-002: Parameter Summary tab (dump upload)

**Status:** Proposed
**Date:** 1 December 2026
**Deciders:** Ashutosh Bajpai (owner), tech lead

## Context

The team exports Auto QA results (for example `qa_export_summary_32.csv`: 5,581 calls, 47 columns, 5.4 MB) and needs Pass, Fail and NA counts and percentages per parameter without building pivot tables by hand. In the export each parameter cell already holds that call's sub-parameter tallies as `score / nP / nF / nNA`, for example `2.00 / 4P / 1F / 0NA`.

Rules that apply (Traya spec and team conventions):

- One verdict per call per parameter: any Fail makes it Fail, otherwise any Pass makes it Pass, otherwise NA. A cell with 0P, 0F and 0NA is Null, kept separate from NA. An empty cell means the parameter was not part of that call and is not counted.
- Dates come from `evaluated_at`, converted to the India date.
- Verdict spellings follow spec section 3.1 (`rules.normalizeVerdict`).

Constraints: Render free plan (512 MB, Node heap capped at 260 MB), login already required, no secrets or audit data in the browser beyond what is shown.

## Decision

A new tab, "Parameter Summary", below Accuracy Pipeline. The file is uploaded to the server, analysed in memory and never written to disk.

### Components

| Part | File | Job |
|---|---|---|
| CSV reader | `server/dump/csv.js` | RFC 4180 parser, no dependencies; handles quotes, line breaks in quotes, BOM, comma, tab or semicolon |
| Engine | `server/dump/engine.js` | Detects the layout, finds ID, date, agent, template, QA score and critical columns, rolls up verdicts, builds summaries and breakdowns. Pure functions, unit tested |
| API | `server/dump/routes.js` | Upload, summary, CSV export, delete; in-memory store per session |
| Compression | `server/compress.js` | Gzip for API JSON and static files (no extra package) |
| Front-end | `public/dump-analyzer.js`, `public/index.html` | Upload with progress, filters, headline cards, parameter table, breakdown matrix |
| Tests | `tests/dump.test.js`, `tests/api.test.js` | 12 engine tests, 5 API tests |
| Benchmarks | `scripts/bench-dump.js`, `scripts/bench-api.js` | Rerun the timing report on any machine or on Render |

### Data flow

1. Browser sends the file as the raw request body (`POST /api/dump/upload?name=...`, `application/octet-stream`). No multipart parsing, upload progress shown.
2. Server checks login, same-origin and the 20 MB limit, reads CSV (own parser) or Excel (SheetJS, first or chosen tab only, dense mode).
3. Engine detects the layout:
   - `export`: Auto QA export, `score / P / F / NA` cells
   - `audit`: audit-sheet tabs with Auto QA and Manual QA columns (both available as a "Verdict source")
   - `wide`: one row per call, one verdict per column; `Parameter > Sub-parameter` names roll up
   - `long`: one row per call and parameter (`call_id, parameter, sub_parameter, result`)
   - `json`: Auto QA JSON output columns
4. Verdicts are stored as one byte per call per parameter (`Uint8Array`), sub-parameter tallies as `Uint16Array`, scores as `Float32Array`. For the sample this is about 2.7 MB.
5. The analysis is kept in memory for 60 minutes, visible only to the session that uploaded it (keyed to the login cookie's random session value). Filters and breakdowns are recomputed from the stored arrays in 1 to 5 ms.
6. Responses carry `Server-Timing` (parse, analyze, summarize) so the timings are visible in the browser's network tab.

### API

| Method and path | Purpose |
|---|---|
| `POST /api/dump/upload?name=&sheet=&sep=` | Analyse a file. Returns id, detected layout and columns, warnings, facets, first summary, timings |
| `GET /api/dump/:id/summary?source=&from=&to=&agent=&template=&groupBy=` | Recompute with filters. `groupBy`: day, week (1 to 7, 8 to 14, 15 to 21, 22 to end), month, agent, auditor, template |
| `GET /api/dump/:id/export.csv?...` | Parameter table as CSV, same filters |
| `DELETE /api/dump/:id` | Drop the analysis |

All need a logged-in session (viewer or admin). Writes need the request to come from the dashboard page.

### Metrics shown

Per parameter, two count levels:

- **Calls:** Pass, Fail, NA, Null (one verdict per call). Pass %, Fail % and NA % are shares of Pass + Fail + NA. Null % is the share of calls where the parameter appears. Pass rate excluding NA = Pass ÷ (Pass + Fail).
- **Sub-parameter checks:** the P, F and NA tallies inside each cell, added up, with the same percentages.
- Average parameter score (from the cell's score).

Headline cards add the average `qa_score` and the critical fail % (`is_critical_fail`). Breakdowns show calls, Pass %, Fail %, NA %, average QA score, critical fail % and the fail % of the 12 parameters with the most fails, per group.

## Options considered

### Option A: Parse on the server, keep compact arrays in memory (chosen)
| Dimension | Assessment |
|---|---|
| Complexity | Medium |
| Cost | None |
| Scalability | About 220 ms for the 5.4 MB sample; 50,000-call files in about 1.2 s |
| Team familiarity | Same stack as the rest of the dashboard |

Pros: one tested engine; rules shared with the accuracy pipeline; filters are instant after upload. Cons: the file passes through the server (in memory only); memory must be budgeted on the free plan.

### Option B: Parse in the browser
Pros: the file never leaves the laptop; no server memory. Cons: SheetJS (about 1 MB) must load in the browser; logic duplicated or bundled for the browser; slower on low-end laptops; harder to test and to reuse for scheduled reports. Kept as a later option if privacy rules require it; the engine has no Node-only code apart from `csv.js` reading Buffers.

### Option C: Save uploads in Google Sheets or a database
Pros: history of uploads. Cons: stores customer names and agent emails from the export; needs credentials and cleanup. Rejected for now.

## Limits and safeguards

- Upload limit 20 MB (`DUMP_MAX_MB`), 200,000 rows, 25 million verdict cells.
- Stored analyses: at most 6 in total, 2 per session, 60 MB in total (`DUMP_MEMORY_MB`), 60 minute expiry (`DUMP_TTL_MINUTES`). Oldest dropped first.
- File contents are never logged or written to disk. All text from the file is escaped before it is shown.
- Text that is not Pass, Fail or NA (for example "Language issue") counts as Null and is listed in the notes.

## Consequences

- Easier: per-parameter Pass, Fail and NA reporting for any template export in seconds; consistent rules with the rest of the dashboard.
- Harder: very large multi-template exports (over 20 MB) must be split or saved as CSV with fewer columns.
- Revisit: browser-side parsing if needed for privacy; saving named reports; comparing two uploads (for example before and after a prompt change).

## Action items
1. [ ] Apply the bundle and run `npm test`.
2. [ ] Run `node scripts/bench-api.js` against Render with a real export and compare with the QA report.
3. [ ] Check the tab visually in a browser (the sandbox could not load the Tailwind styling).
4. [ ] Decide whether viewers or only admins may upload dumps (currently viewers can).
