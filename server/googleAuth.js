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
let cached = { token: null, exp: 0 };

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

function signJwt(acc, nowSec) {
  const enc = o => Buffer.from(JSON.stringify(o)).toString("base64url");
  const head = enc({ alg: "RS256", typ: "JWT" });
  const claims = enc({ iss: acc.email, scope: SCOPE, aud: TOKEN_URL, iat: nowSec, exp: nowSec + 3600 });
  const signature = crypto.createSign("RSA-SHA256").update(`${head}.${claims}`).sign(acc.key).toString("base64url");
  return `${head}.${claims}.${signature}`;
}

async function getAccessToken() {
  const acc = loadAccount();
  if (!acc) return null;
  if (cached.token && Date.now() < cached.exp - 5 * 60 * 1000) return cached.token;
  const assertion = signJwt(acc, Math.floor(Date.now() / 1000));
  const res = await fetch(TOKEN_URL, {
    method: "POST",
    headers: { "Content-Type": "application/x-www-form-urlencoded" },
    body: new URLSearchParams({ grant_type: "urn:ietf:params:oauth:grant-type:jwt-bearer", assertion }),
    signal: AbortSignal.timeout(20000)
  });
  if (!res.ok) {
    cached = { token: null, exp: 0 };
    throw Object.assign(new Error(`Google sign-in for the service account failed (HTTP ${res.status})`), { code: res.status });
  }
  const body = await res.json();
  cached = { token: body.access_token, exp: Date.now() + (Number(body.expires_in) || 3600) * 1000 };
  return cached.token;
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

module.exports = { authHeaders, serviceAccountEmail, _internals: { signJwt, reset: () => { account = null; cached = { token: null, exp: 0 }; } } };
