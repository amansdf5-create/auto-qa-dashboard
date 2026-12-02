# Handoff: daily fail review emails

On `main` (merged and extended beyond the initial `daily-review` branch). Everything below is built and tested (`npm test`, 85 automated tests passing).

## What the feature does

Daily Fail Review tab (below Parameter Summary), admin only, after an Auto QA export is uploaded:

1. Pick a day (`evaluated_at`, IST) and optional segment filter.
2. Per segment (`group_code`): top 5 parameters by Fail % that day (minimum 10 evaluated calls per parameter), every call that failed any of them, split round robin between that segment's QAs.
3. Preview, customize format/draft if needed, then Send (two clicks). One email per segment to all of its QAs, from `MAIL_FROM`, greeting "Hi team", a "Calls per QA" line, and a table (grouped by Parameter & QA, or one row per Call with Agent).
4. Guards: same segment and day needs "Send again anyway" / Resend; every send is logged (`GET /api/review/log` and the **Send log** modal).

QA mapping: header button **QA mapping** (admin). Segment-wise editor: QA name and email under each segment.
Email format: **Email format** button (admin) to edit reusable subject/body/table layout/signature, plus **Copy for Render** (`REVIEW_EMAIL_TEMPLATE`).

## Files

| Area | File |
|---|---|
| Ranking, split, email draft, QA list, send log | `server/dump/review.js` |
| Routes: preview, send, QA list, log, Gmail connect | `server/dump/routes.js` (mounted in `server/index.js` at `/api/dump/:id/review/*` and `/api/review/*`) |
| Email sending (Gmail sign-in, service account, SMTP) | `server/mailer.js`, `server/gmailOAuth.js`, `server/googleAuth.js` |
| Front end | `public/review-mailer.js`, panel and QA mapping modal in `public/index.html`, hook in `public/dump-analyzer.js`, header button toggle in `public/app.js` |
| Tests | `tests/review.test.js`, `tests/gmailOAuth.test.js`, `tests/api.test.js` (review section), `tests/helpers/fakeSmtp.js` |
| Decisions | `docs/adr-003-daily-review-emails.md` |

## Setup (production)

1. Google Cloud project `double-scholar-516412-p1`: enable **Gmail API**; OAuth consent screen user type **Internal**, scope `gmail.send`.
2. OAuth web client `967141167784-lr6271m6lc8bum37cdovnvg72pcrn4a7.apps.googleusercontent.com` > Authorised redirect URIs: add `https://auto-qa-dashboard.onrender.com/api/review/oauth/callback`.
3. Render settings:
   - `GOOGLE_OAUTH_CLIENT_ID` = the client ID above
   - `GOOGLE_OAUTH_CLIENT_SECRET` = from the downloaded client file (never commit it)
   - `MAIL_FROM` = `ashutoshbajpai@traya.health`, `MAIL_FROM_NAME` = `Ashutosh Bajpai`
4. Deploy. Dashboard > Parameter Summary > upload an export > **Connect Gmail** > sign in as `MAIL_FROM` (other accounts are refused).
5. Render free has no disk. After sign-in, copy the encrypted value shown into `GMAIL_TOKEN_ENC`. After saving the QA mapping, copy the text under "Paste a list instead" into `QA_RECIPIENTS`.
6. First send: map only yourself to one segment and send a test.

## Run tests

```
npm install
npm test
```

## Security notes

- No secret or token reaches the browser. The Gmail refresh token is stored AES-256-GCM encrypted with `SESSION_SECRET`.
- All review endpoints need the admin role; writes need the dashboard origin.
- The OAuth callback is authorised by a single-use 10 minute state (the Strict session cookie is not sent on Google's redirect).
