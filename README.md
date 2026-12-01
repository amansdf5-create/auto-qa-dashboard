# Traya Auto QA accuracy dashboard

Compares Auto QA verdicts with manual audit verdicts for 14 segments across 5 Google Sheets, and builds the weekly and monthly accuracy pipeline.

## How it works

| Part | File |
|---|---|
| Spec rules: verdicts, dates, weeks, confusion cells | `server/rules.js` |
| Reads one audit tab into calls (row rule, columns, issues) | `server/sheetParser.js` |
| Segment list, tab names, Google Sheet IDs | `server/segments.js` |
| Loading, cache, live sync, dashboard APIs | `server/dataService.js` |
| Pipeline tables (run_meta, agg_week, agg_month, param_status, failures, repetitive_all_weeks) | `server/pipelineService.js` |
| HTTP routes, admin token, uploads, background sync | `server/index.js` |
| Saved user changes (overrides, custom segments, thresholds, sync status) | `server/store.js` |

The dashboard and the pipeline both read the same parsed data, so they always show the same numbers.

## Rules (Traya build specification)

- Pass: `p`, `pace`, `p-ass`, or `p` followed by 2 or more of a/s/e. Fail: `f`, or `f` followed by 1 to 5 of a/i/s/l. NA: `na`, `naa`, `n/a`, `n a`, `ma`, `n`. Text after `(` and stray punctuation is ignored. Anything else (`-`, `Incomplete call`, `Language issue`, empty) is blank.
- A row is kept when at least one parameter has a Pass, Fail or NA. Rows with only text are skipped and counted under "skipped".
- Dates: Excel dates, `dd/mm/yyyy`, `dd-mm-yy`, `27th aug`, `12 sept.`, spaces inside dates. Impossible, future or pre-2025 dates are not guessed: the row is kept for All Time but listed under unparsed dates and left out of week and month views.
- Recall = true pass / (true pass + false fail). Specificity = true fail / (true fail + false pass). Accuracy = (true pass + true fail) / (true pass + true fail + false fail + false pass).
- Weeks: days 1 to 7, 8 to 14, 15 to 21, 22 to month end.
- The pipeline shows the latest 3 months that have data (`months_window`, or `?months=N`).

## When a tab is renamed in Google Sheets

Add the new name at the front of `sheetNames` for that segment in `server/segments.js`. If no listed tab exists, the dashboard keeps the last good data and shows the error in the sync panel.

## Setup on Render

Environment variables:

| Variable | Purpose |
|---|---|
| `ADMIN_TOKEN` | Required for any change (sync now, transcript-error flags, thresholds, add segment, upload). Without it the dashboard is read-only. |
| `AUTO_SYNC_MINUTES` | Background sync interval. Default 30. |
| `DATA_DIR` | Optional path of a persistent disk. Without it, transcript-error flags and threshold changes are lost when Render restarts. |

Every Google Sheet must be shared as "Anyone with the link can view", because the server downloads the export without signing in.

### Sync every 30 minutes on the free plan

Render's free plan sleeps when idle, which stops the server's own timer. `.github/workflows/sync.yml` wakes the server and runs a sync every 30 minutes. Add two repository secrets (Settings, Secrets and variables, Actions): `DASHBOARD_URL` (for example `https://auto-qa-dashboard.onrender.com`) and `ADMIN_TOKEN`.

## Tests

```
npm install
npm test
```

`tests/api.test.js` starts the real server on a random port and checks all 14 segments, the PC Male November Pace/Rushing numbers, dashboard and pipeline agreement, the admin token and file path protection.

## Cache

`server/compact_cache.json.gz` lets the server start in well under a second without parsing workbooks. It is rebuilt automatically after every sync that changes a file, and ignored (rebuilt from the workbooks) when `CACHE_VERSION` in `dataService.js` changes.
