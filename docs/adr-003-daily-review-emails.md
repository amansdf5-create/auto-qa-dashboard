# ADR 003: Daily fail review emails

Status: accepted, 1 December 2026

## Context

QA leads want each day's Auto QA fails reviewed by human QAs. Per segment, the top 5 parameters by Fail % for one day are chosen, every call that failed any of them is collected, the calls are split between that segment's QAs, and each QA gets an email from ashutoshbajpai@traya.health with a table of Call ID, Segment, Failed parameter(s) and QA name.

## Decision

- **Computation on the stored analysis.** `server/dump/review.js` reads the per-call verdict arrays the Parameter Summary already holds, so no file is parsed again. The day comes from `evaluated_at` in IST. Parameters need at least 10 evaluated calls that day (configurable) so a 1 of 2 fail does not rank as 50%. Ranking: Fail %, then fail count, then name.
- **Split.** Calls sorted by number of failed parameters (most first), then dealt round robin to the segment's QAs sorted by name. Deterministic: the same input gives the same assignment.
- **Preview then send.** The preview is stored on the server for 30 minutes, bound to the admin session that made it. Send takes only the preview ID, so the browser cannot change recipients or content between preview and send. A preview is consumed on send.
- **Duplicate guard.** A send log (`review_send_log.json`) blocks a second send for the same segment and day unless the admin confirms.
- **Transport.** Gmail API with the existing service account and domain-wide delegation (JWT `sub` = sender, scope `gmail.send` only), over HTTPS. Fallback: a built-in minimal SMTP client (implicit TLS 465 or STARTTLS 587) with an app password. No new npm dependency. All credentials are server environment variables; nothing reaches the browser.
- **QA list.** Edited in the dashboard; `QA_RECIPIENTS` environment variable is the durable fallback for hosts without a disk.
- **Admin only.** Every review endpoint requires the admin role and the dashboard origin on writes.

## Consequences

- Needs a one-time Workspace admin step (domain-wide delegation) or an app password.
- Delegation for `gmail.send` lets the service account send as any user in the domain. Keep the service account key in Render only and restrict who can edit it.
- Render free: the saved QA list and send log reset when the instance restarts; `QA_RECIPIENTS` covers the list, the log only matters within a day.
- Emails go out one by one; 20 QAs take a few seconds. Gmail's per-user sending limit (2,000 per day on Workspace) is far above this use.

## Update, 1 December 2026: one email per segment, Gmail sign-in

- **One email per segment** to all of that segment's QAs, greeting "Hi team", with a "Calls per QA" line. Table: one row per parameter and QA (Parameter | Call IDs | Segment | QA name), call IDs grouped in the row. Replaces one email per QA, which repeated the QA's own name on every row.
- **Gmail sign-in (OAuth web client)** is now the first choice (`gmail_oauth`). The sender signs in once from the dashboard; scope is `gmail.send` plus `openid email` to confirm the account matches `MAIL_FROM`. The refresh token is stored encrypted (AES-256-GCM, key from `SESSION_SECRET`) in the data folder, or in the `GMAIL_TOKEN_ENC` setting on hosts without a disk. The client secret lives only in Render settings.
- The callback returns from Google as a cross-site navigation, so the SameSite=Strict session cookie is not sent; it is authorised by a single-use, 10 minute random state created by an admin at start.
- Revoked access (`invalid_grant`) disconnects automatically and the panel asks to connect again. A token kept in `GMAIL_TOKEN_ENC` must also be removed from Render to fully disconnect.
- Compared with the service account route: no Workspace admin delegation needed, and access is limited to one mailbox.
