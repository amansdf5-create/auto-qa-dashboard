// Gmail sending through Google sign-in (OAuth 2.0 web client), no extra packages.
//
// Setup: GOOGLE_OAUTH_CLIENT_ID and GOOGLE_OAUTH_CLIENT_SECRET (or GOOGLE_OAUTH_CLIENT_JSON with the
// whole downloaded client file) and MAIL_FROM. An admin clicks "Connect Gmail" once and signs in as
// MAIL_FROM; Google returns a refresh token that the server keeps, encrypted with SESSION_SECRET.
// Scope is gmail.send only (plus openid email to confirm which mailbox signed in).
// Nothing here is ever sent to the browser except the encrypted token for the Render setting.
const crypto = require("crypto");
const store = require("./store");

const TOKEN_FILE = "gmail_oauth_token.json";
const SCOPES = ["openid", "email", "https://www.googleapis.com/auth/gmail.send"];
const STATE_TTL_MS = 10 * 60 * 1000;
const states = new Map(); // state -> { by, exp }
let access = null;        // { token, exp }

function client() {
  let id = (process.env.GOOGLE_OAUTH_CLIENT_ID || "").trim();
  let secret = (process.env.GOOGLE_OAUTH_CLIENT_SECRET || "").trim();
  if ((!id || !secret) && process.env.GOOGLE_OAUTH_CLIENT_JSON) {
    try {
      const j = JSON.parse(process.env.GOOGLE_OAUTH_CLIENT_JSON);
      const c = j.web || j.installed || j;
      id = id || c.client_id || "";
      secret = secret || c.client_secret || "";
    } catch { /* ignored: reported as not configured */ }
  }
  return id && secret ? { id, secret } : null;
}

function redirectUri(req) {
  if (process.env.OAUTH_REDIRECT_URL) return process.env.OAUTH_REDIRECT_URL.trim();
  const base = (process.env.RENDER_EXTERNAL_URL || (req ? `${req.protocol}://${req.get("host")}` : "")).replace(/\/+$/, "");
  return `${base}/api/review/oauth/callback`;
}

// --- encrypted token at rest -------------------------------------------------
function key() {
  const secret = process.env.SESSION_SECRET || "";
  if (secret.length < 32) throw new Error("SESSION_SECRET must be set (32+ characters) to store the Gmail token");
  return crypto.createHash("sha256").update(`gmail-oauth-token|${secret}`).digest();
}
function encrypt(obj) {
  const iv = crypto.randomBytes(12);
  const c = crypto.createCipheriv("aes-256-gcm", key(), iv);
  const body = Buffer.concat([c.update(JSON.stringify(obj), "utf-8"), c.final()]);
  return `v1.${Buffer.concat([iv, c.getAuthTag(), body]).toString("base64url")}`;
}
function decrypt(enc) {
  const raw = Buffer.from(String(enc).replace(/^v1\./, ""), "base64url");
  const d = crypto.createDecipheriv("aes-256-gcm", key(), raw.subarray(0, 12));
  d.setAuthTag(raw.subarray(12, 28));
  return JSON.parse(Buffer.concat([d.update(raw.subarray(28)), d.final()]).toString("utf-8"));
}

function savedToken() {
  const sources = [store.readJson(TOKEN_FILE, null)?.enc, process.env.GMAIL_TOKEN_ENC];
  for (const enc of sources) {
    if (!enc) continue;
    try { const t = decrypt(enc); if (t && t.refreshToken) return t; } catch { /* wrong secret or edited value */ }
  }
  return null;
}

function status() {
  const t = client() ? savedToken() : null;
  return { configured: Boolean(client()), connected: Boolean(t), email: t ? t.email : null, connectedAt: t ? t.at : null };
}

// --- sign-in flow ------------------------------------------------------------
function startUrl(req, by) {
  const c = client();
  if (!c) throw Object.assign(new Error("Google OAuth client is not set (GOOGLE_OAUTH_CLIENT_ID / GOOGLE_OAUTH_CLIENT_SECRET)"), { status: 400 });
  const now = Date.now();
  for (const [s, v] of states) if (v.exp < now) states.delete(s);
  const state = crypto.randomBytes(24).toString("base64url");
  states.set(state, { by, exp: now + STATE_TTL_MS, redirect: redirectUri(req) });
  const from = (process.env.MAIL_FROM || "").trim();
  const q = new URLSearchParams({
    client_id: c.id, redirect_uri: redirectUri(req), response_type: "code", scope: SCOPES.join(" "),
    access_type: "offline", prompt: "consent", include_granted_scopes: "false", state
  });
  if (from) { q.set("login_hint", from); q.set("hd", from.split("@")[1]); }
  return `https://accounts.google.com/o/oauth2/v2/auth?${q}`;
}

async function tokenRequest(params) {
  const res = await fetch("https://oauth2.googleapis.com/token", {
    method: "POST",
    headers: { "Content-Type": "application/x-www-form-urlencoded" },
    body: new URLSearchParams(params).toString(),
    signal: AbortSignal.timeout(20000)
  });
  const body = await res.json().catch(() => ({}));
  if (!res.ok) throw Object.assign(new Error(`Google token error: ${body.error_description || body.error || res.status}`), { code: body.error });
  return body;
}

async function handleCallback({ code, state, error }) {
  const s = states.get(state || "");
  states.delete(state || "");
  if (!s || s.exp < Date.now()) throw Object.assign(new Error("This sign-in link expired or was already used. Start again from the dashboard."), { status: 400 });
  if (error) throw Object.assign(new Error(`Google sign-in was cancelled (${error}).`), { status: 400 });
  const c = client();
  const tok = await tokenRequest({ code, client_id: c.id, client_secret: c.secret, redirect_uri: s.redirect, grant_type: "authorization_code" });
  if (!tok.refresh_token) throw new Error("Google did not return a refresh token. Remove the app's access at myaccount.google.com/permissions and connect again.");
  if (!String(tok.scope || "").includes("gmail.send")) throw new Error("Gmail send permission was not granted. Connect again and allow sending email.");
  // id_token comes straight from Google's token endpoint over TLS, so its claims can be read directly
  const claims = JSON.parse(Buffer.from(String(tok.id_token || "").split(".")[1] || "", "base64url").toString() || "{}");
  const email = String(claims.email || "").toLowerCase();
  const from = (process.env.MAIL_FROM || "").trim().toLowerCase();
  if (!email || claims.email_verified === false) throw new Error("Could not confirm which Google account signed in.");
  if (from && email !== from) throw new Error(`Signed in as ${email}, but emails must go from ${from}. Sign in with ${from}.`);
  const record = { refreshToken: tok.refresh_token, email, at: new Date().toISOString(), by: s.by };
  const enc = encrypt(record);
  store.writeJson(TOKEN_FILE, { enc });
  access = { token: tok.access_token, exp: Date.now() + (Number(tok.expires_in || 3600) - 120) * 1000 };
  return { email, enc, persistent: store.PERSISTENT };
}

async function getAccessToken() {
  if (access && access.exp > Date.now()) return access.token;
  const c = client();
  const t = c && savedToken();
  if (!t) throw new Error("Gmail is not connected. An admin needs to click Connect Gmail and sign in as the sender.");
  try {
    const tok = await tokenRequest({ client_id: c.id, client_secret: c.secret, refresh_token: t.refreshToken, grant_type: "refresh_token" });
    access = { token: tok.access_token, exp: Date.now() + (Number(tok.expires_in || 3600) - 120) * 1000 };
    return access.token;
  } catch (err) {
    if (err.code === "invalid_grant") { disconnect(); throw new Error("Gmail access was revoked or expired. Click Connect Gmail again."); }
    throw err;
  }
}

function disconnect() {
  access = null;
  store.remove(TOKEN_FILE);
}

module.exports = { status, startUrl, handleCallback, getAccessToken, disconnect, redirectUri, _internals: { encrypt, decrypt, states, reset: () => { access = null; states.clear(); } } };
