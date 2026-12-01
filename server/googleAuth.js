// Optional private access to Google Sheets through a Google service account.
//
// When GOOGLE_SERVICE_ACCOUNT_JSON is set (the JSON key file contents, or its base64), the
// server signs a short-lived JWT with the account's private key, swaps it for a Google access
// token and downloads the exports with it. The sheets can then be shared only with the service
// account's email instead of "Anyone with the link".
//
// The key, the signed JWT and the access token stay inside the server process: they are never
// logged, never written to disk and never sent to a browser.
const crypto = require("crypto");

const SCOPE = "https://www.googleapis.com/auth/drive.readonly";
const TOKEN_URL = "https://oauth2.googleapis.com/token";

let account = null;
let cached = new Map(); // "scope|subject" -> { token, exp }

function loadAccount() {
  if (account !== null) return account;
  const raw = process.env.GOOGLE_SERVICE_ACCOUNT_JSON || "";
  if (!raw) return (account = false);
  try {
    const text = raw.trim().startsWith("{") ? raw : Buffer.from(raw, "base64").toString("utf-8");
    const json = JSON.parse(text);
    if (!json.client_email || !json.private_key) throw new Error("missing client_email or private_key");
    account = { email: json.client_email, key: json.private_key };
    console.log(`[Google] Using service account ${json.client_email.replace(/^(.{3}).*(@.*)$/, "$1***$2")}`);
  } catch (e) {
    console.error(`[Google] GOOGLE_SERVICE_ACCOUNT_JSON is not valid (${e.message}); falling back to public links.`);
    account = false;
  }
  return account;
}

// subject: the Workspace user to act as (domain-wide delegation), e.g. for sending Gmail
function signJwt(acc, nowSec, scope = SCOPE, subject = null) {
  const enc = o => Buffer.from(JSON.stringify(o)).toString("base64url");
  const head = enc({ alg: "RS256", typ: "JWT" });
  const body = { iss: acc.email, scope, aud: TOKEN_URL, iat: nowSec, exp: nowSec + 3600 };
  if (subject) body.sub = subject;
  const claims = enc(body);
  const signature = crypto.createSign("RSA-SHA256").update(`${head}.${claims}`).sign(acc.key).toString("base64url");
  return `${head}.${claims}.${signature}`;
}

async function getAccessToken({ scope = SCOPE, subject = null } = {}) {
  const acc = loadAccount();
  if (!acc) return null;
  const key = `${scope}|${subject || ""}`;
  const hit = cached.get(key);
  if (hit && Date.now() < hit.exp - 5 * 60 * 1000) return hit.token;
  const assertion = signJwt(acc, Math.floor(Date.now() / 1000), scope, subject);
  const res = await fetch(TOKEN_URL, {
    method: "POST",
    headers: { "Content-Type": "application/x-www-form-urlencoded" },
    body: new URLSearchParams({ grant_type: "urn:ietf:params:oauth:grant-type:jwt-bearer", assertion }),
    signal: AbortSignal.timeout(20000)
  });
  if (!res.ok) {
    cached.delete(key);
    let detail = "";
    try { detail = (await res.json()).error_description || ""; } catch (e) { /* no body */ }
    throw Object.assign(new Error(`Google sign-in for the service account failed (HTTP ${res.status}${detail ? `: ${detail}` : ""})`), { code: res.status });
  }
  const body = await res.json();
  const entry = { token: body.access_token, exp: Date.now() + (Number(body.expires_in) || 3600) * 1000 };
  cached.set(key, entry);
  return entry.token;
}

// Headers to add to a Google export request ({} when no service account is configured)
async function authHeaders() {
  const token = await getAccessToken();
  return token ? { Authorization: `Bearer ${token}` } : {};
}

function serviceAccountEmail() {
  const acc = loadAccount();
  return acc ? acc.email : null;
}

module.exports = { authHeaders, getAccessToken, serviceAccountEmail, _internals: { signJwt, reset: () => { account = null; cached = new Map(); } } };
