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
| HTTP routes, security headers, uploads, background sync | `server/index.js` |
| Login, sessions, roles, rate limiting | `server/auth.js` |
| Optional private Google access (service account) | `server/googleAuth.js` |
| Saved user changes (overrides, custom segments, thresholds, sync status) | `server/store.js` |

The dashboard and the pipeline both read the same parsed data, so they always show the same numbers.

## Parameter Summary tab

Upload an Auto QA export (for example `qa_export_summary_*.csv`) or an audit sheet and get Pass, Fail, NA and Null counts and percentages per parameter, at call level (one rolled-up verdict per call) or sub-parameter check level, with date, week, agent, auditor and template breakdowns and a CSV export. Files are analysed in memory and never saved. Design: `docs/adr-002-parameter-summary.md`. Timings: `docs/QA_REPORT_parameter_summary.md`.

| Setting | Default | Purpose |
|---|---|---|
| `DUMP_MAX_MB` | 20 | Upload size limit |
| `DUMP_MEMORY_MB` | 60 | Memory for stored analyses (oldest dropped first) |
| `DUMP_TTL_MINUTES` | 60 | How long an analysis stays available |
| `DUMP_MAX_ANALYSES` | 6 | Stored analyses in total (2 per session) |

Benchmarks: `node scripts/bench-dump.js` (engine) and `BASE_URL=... PASSWORD=... DUMP=file.csv node scripts/bench-api.js` (all APIs).

## Daily fail review emails

On the Parameter Summary tab, after an Auto QA export is uploaded, admins see **Daily fail review emails**:

1. Pick a day (from `evaluated_at`, IST). Defaults: top 5 parameters, at least 10 evaluated calls per parameter.
2. **Preview emails**: per segment (`group_code`), the top 5 parameters by Fail % for that day, every call that failed any of them, and the split between that segment's QAs (round robin, so counts differ by at most one).
3. **Send emails** (click twice to confirm). One email per segment goes from `MAIL_FROM` to all of that segment's QAs, addressed "Hi team", with a "Calls per QA" line and a table with one row per parameter and QA: Parameter | Call IDs (grouped) | Segment | QA name.

Guards: a preview blocks accidental duplicate sends for the same segment and day unless explicitly confirmed ("Send again anyway" / Resend); every send is logged (`GET /api/review/log` and **Send log** in the Daily Fail Review tab). Segments with no QA mapped are listed as warnings and skipped.

**QA mapping & Email format**: admins click **QA mapping** or **Email format**. In **Email format**, pick **All segments** to apply a single format to every segment at once, or pick an individual segment to customize only that segment, and click any variable chip (`{{segment}}`, `{{date}}`, `{{calls}}`, etc.) to insert it at the cursor.

**Keeping mappings, Gmail login & formats across restarts and devices (Render free tier):**
Render's free disk resets on restarts. To keep QA mappings, the connected Gmail account, email formats, send log, and overrides permanently shared across all users and devices without a paid Render Disk, set **either**:
- **Private GitHub Gist (free):** `STATE_GIST_ID` and `GITHUB_STATE_TOKEN` (a personal access token with `gist` scope pointing to one secret Gist).
- **Upstash Redis (free):** `UPSTASH_REDIS_REST_URL` and `UPSTASH_REDIS_REST_TOKEN`.
*(Fallback if neither is set: `QA_RECIPIENTS`, `GMAIL_TOKEN_ENC`, and `REVIEW_EMAIL_TEMPLATE` env vars plus browser `localStorage` auto-restore.)*

**Sending setup** (pick one):

- *Gmail sign-in (in use)*: OAuth web client `967141167784-...apps.googleusercontent.com` in Google Cloud project `double-scholar-516412-p1`.
  1. Google Cloud > APIs and Services: enable the **Gmail API**; on the OAuth consent screen set user type **Internal** and add scope `gmail.send`.
  2. Credentials > the web client > Authorised redirect URIs: add `https://auto-qa-dashboard.onrender.com/api/review/oauth/callback` (the dashboard shows the exact value).
  3. Render settings: `GOOGLE_OAUTH_CLIENT_ID`, `GOOGLE_OAUTH_CLIENT_SECRET`, `MAIL_FROM=ashutoshbajpai@traya.health`.
  4. In the dashboard: Parameter Summary > Daily fail review emails > **Connect Gmail**, sign in as `MAIL_FROM`. Any other account is refused.
  5. Render free has no disk: copy the encrypted value shown after sign-in into `GMAIL_TOKEN_ENC` on Render so the connection survives restarts. It only works with this server's `SESSION_SECRET`.
- *Gmail API (recommended)*: uses the existing `GOOGLE_SERVICE_ACCOUNT_JSON`. A Google Workspace admin opens Admin console > Security > Access and data control > API controls > Domain-wide delegation, adds the service account's client ID with scope `https://www.googleapis.com/auth/gmail.send`, and enables the Gmail API in the service account's Google Cloud project. Set `MAIL_FROM`. Runs over HTTPS, so it works on Render free.
- *SMTP fallback*: turn on 2-step verification for `MAIL_FROM`, create an app password, set `SMTP_PASS` (and `MAIL_TRANSPORT=smtp`). Render free blocks outbound SMTP ports, so this needs a paid instance.

The banner under the panel says which method is active and whether sending is ready. Details: `docs/adr-003-daily-review-emails.md`.

## Rules (Traya build specification)

- Pass: `p`, `pace`, `p-ass`, or `p` followed by 2 or more of a/s/e. Fail: `f`, or `f` followed by 1 to 5 of a/i/s/l. NA: `na`, `naa`, `n/a`, `n a`, `ma`, `n`. Text after `(` and stray punctuation is ignored. Anything else (`-`, `Incomplete call`, `Language issue`, empty) is blank.
- A row is kept when at least one parameter has a Pass, Fail or NA. Rows with only text are skipped and counted under "skipped".
- Dates: Excel dates, `dd/mm/yyyy`, `dd-mm-yy`, `27th aug`, `12 sept.`, spaces inside dates. Impossible, future or pre-2025 dates are not guessed: the row is kept for All Time but listed under unparsed dates and left out of week and month views.
- Recall = true pass / (true pass + false fail). Specificity = true fail / (true fail + false pass). Accuracy = (true pass + true fail) / (true pass + true fail + false fail + false pass).
- Weeks: days 1 to 7, 8 to 14, 15 to 21, 22 to month end.
- The pipeline shows the latest 3 months that have data (`months_window`, or `?months=N`).

## When a tab is renamed in Google Sheets

Add the new name at the front of `sheetNames` for that segment in `server/segments.js`. If no listed tab exists, the dashboard keeps the last good data and shows the error in the sync panel.

## Security model

See `docs/adr-001-authentication.md`. In short: password login (viewer and admin), an HttpOnly SameSite=Strict session cookie that page scripts cannot read, every data endpoint behind login, admin and same-origin checks on changes, login rate limiting, no secrets in URLs, response bodies or browser storage, raw sheet links shown to admins only.

## Setup on Render

Environment variables (set in the Render dashboard, never in the code):

| Variable | Purpose |
|---|---|
| `DASHBOARD_PASSWORD` | Viewer login (12+ characters) |
| `ADMIN_PASSWORD` | Admin login: sync now, transcript-error flags, thresholds, segments, uploads |
| `SESSION_SECRET` | 32+ random characters that sign the login cookie. Without it, everyone is logged out on restart |
| `SYNC_TOKEN` | Used only by the scheduled GitHub job |
| `AUTO_SYNC_MINUTES` | Background sync interval. Default 30 |
| `GOOGLE_SERVICE_ACCOUNT_JSON` | Optional. Service account key (JSON or base64). Lets the sheets be private |
| `DATA_DIR` | Optional persistent disk path, so flags and threshold changes survive restarts |

Without a service account, every Google Sheet must be shared as "Anyone with the link can view". With one, share each sheet with the service account email (Viewer) and turn link sharing off.

### Sync every 30 minutes on the free plan

The server runs a lightweight sequential catch-up 15 seconds after startup and then rotates through the 5 Google Sheets one sheet at a time (`~6` minutes apart for a 30-minute cycle via `AUTO_SYNC_MINUTES`), while logged-in browsers auto-refresh every 60 seconds when new data arrives. Because Render's free plan sleeps when idle, `.github/workflows/sync.yml` wakes the server and triggers a sync every 30 minutes. Add two repository secrets (Settings, Secrets and variables, Actions): `DASHBOARD_URL` (for example `https://auto-qa-dashboard.onrender.com`) and `SYNC_TOKEN`.

## Tests

```
npm install
npm test
```

`tests/api.test.js` starts the real server on a random port and checks login and session cookie flags, rate limiting, CSRF and role checks, all 14 segments, the PC Male November Pace/Rushing numbers, dashboard and pipeline agreement, and file path protection.

## Cache

`server/compact_cache.json.gz` lets the server start in well under a second without parsing workbooks. It is rebuilt automatically after every sync that changes a file, and ignored (rebuilt from the workbooks) when `CACHE_VERSION` in `dataService.js` changes.
