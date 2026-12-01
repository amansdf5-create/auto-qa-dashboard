# ADR-001: Dashboard login and Google access

**Status:** Accepted
**Date:** 1 December 2026
**Deciders:** Omkar Shindekar (owner), tech lead

## Context

The dashboard shows call-level audit data (call IDs, auditor names, verdicts) for 14 segments. Before this change:

- Every read endpoint was public. Anyone with the Render link could download all audit data.
- The public page source contained the 5 Google Sheet links, and the sheets had to be shared as "Anyone with the link", so anyone could also open the raw sheets.
- The first fix used an admin token typed into a prompt, kept in sessionStorage and sent in a request header. Page scripts could read it, and it showed in plain form on every request.

Requirements: no secret readable by page scripts or placed in URLs, response bodies or browser storage; reads gated; changes limited to admins; scheduled sync keeps working on Render's free plan.

## Decision

1. Password login with two roles (viewer, admin). Passwords live only in Render environment variables.
2. After login the server sets one signed session cookie: HttpOnly, Secure, SameSite=Strict, `__Host-` prefix, 12 hour expiry. It carries the role, an expiry and a keyed fingerprint of the current password (changing a password logs everyone out). No token is ever returned in a response body.
3. Every `/api` route except `/api/health` and the login routes needs a session. Changes need an admin session and a same-origin request (Origin must match Host).
4. Login is rate limited (5 failures per IP per 15 minutes, 50 overall).
5. The scheduled sync uses a separate `SYNC_TOKEN`, sent only from GitHub Actions to the server as a Bearer header. It returns a summary only.
6. Optional: `GOOGLE_SERVICE_ACCOUNT_JSON`. The server signs its own Google JWT (RS256) and downloads exports with a short-lived access token, so the sheets can be shared only with the service account instead of publicly. The key and tokens never leave the server process.
7. Raw sheet links are returned to admins only. Content Security Policy limits data connections to the dashboard's own origin; API responses are `no-store`.

## Options considered

### Option A: Signed HttpOnly session cookie (chosen)
| Dimension | Assessment |
|---|---|
| Complexity | Low: about 200 lines, no new packages |
| Cost | None |
| Scalability | Stateless, works across restarts if SESSION_SECRET is set |
| Team familiarity | High |

Pros: page scripts cannot read the session; nothing secret in URLs or storage; no database.
Cons: shared passwords instead of named users; a session cannot be revoked one by one (rotate SESSION_SECRET or the password to end all sessions).

### Option B: JWT in localStorage with an Authorization header
Pros: common pattern for single-page apps. Cons: any injected script can read and send the token; visible on every request. Rejected.

### Option C: Google sign-in (OAuth, @traya.health accounts only)
Pros: named users, no shared passwords, access ends when someone leaves. Cons: needs a Google Cloud OAuth client and consent screen setup; more moving parts. Recommended as the next step.

## Consequences

- Easier: sharing the dashboard safely; making the Google Sheets private.
- Harder: everyone needs the password; passwords must be rotated when people leave.
- What a logged-in person can always see in their own browser's network tab: their own session cookie in request headers and the password in the one login request they typed. This cannot be hidden from the person using the browser; it can only be kept away from other sites, page scripts and URLs, which this design does.
- Revisit: Option C; replacing the Tailwind CDN with a build step so `unsafe-eval` can be dropped from the Content Security Policy.

## Action items
1. [ ] Set DASHBOARD_PASSWORD, ADMIN_PASSWORD, SESSION_SECRET, SYNC_TOKEN on Render.
2. [ ] Add SYNC_TOKEN and DASHBOARD_URL as GitHub Actions secrets.
3. [ ] Create a Google service account, set GOOGLE_SERVICE_ACCOUNT_JSON, share the 5 sheets with it, then turn off "Anyone with the link".
4. [ ] Make the repository private and remove the workbooks from git history.
5. [ ] Plan Google sign-in (Option C).
