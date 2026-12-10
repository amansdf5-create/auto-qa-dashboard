// Login and sessions.
//
// - Two roles: viewer (reads the dashboard) and admin (also changes data).
// - After login the browser holds one signed session cookie that is HttpOnly (page scripts,
//   including any injected script, cannot read it), Secure (HTTPS only), SameSite=Strict
//   (never sent from other sites) and expires after SESSION_HOURS.
// - Passwords and the signing secret live only in server environment variables. Nothing secret
//   is put in a URL, in a response body, in localStorage/sessionStorage or in the page source.
// - SYNC_TOKEN is for the scheduled sync job only (server to server), never used by a browser.
const crypto = require("crypto");

const IS_PROD = process.env.NODE_ENV === "production";
const SESSION_HOURS = Math.min(72, Math.max(1, Number(process.env.SESSION_HOURS || 12)));
const COOKIE_NAME = IS_PROD ? "__Host-qa_session" : "qa_session";

let SECRET = process.env.SESSION_SECRET || "";
if (SECRET.length < 32) {
  if (SECRET) console.warn("[Auth] SESSION_SECRET is shorter than 32 characters; using a random secret instead.");
  else console.warn("[Auth] SESSION_SECRET is not set; sessions will end whenever the server restarts.");
  SECRET = crypto.randomBytes(48).toString("hex");
}

const PASSWORDS = {
  admin: process.env.ADMIN_PASSWORD || "",
  viewer: process.env.DASHBOARD_PASSWORD || ""
};
const SYNC_TOKEN = process.env.SYNC_TOKEN || "";

for (const [role, pw] of Object.entries(PASSWORDS)) {
  if (pw && pw.length < 12) console.warn(`[Auth] The ${role} password is shorter than 12 characters.`);
}
if (!PASSWORDS.admin && !PASSWORDS.viewer) console.warn("[Auth] No passwords set: nobody can log in, so the dashboard API is locked.");

// Compare secrets without leaking their length or content through timing
function safeEqual(a, b) {
  const ha = crypto.createHmac("sha256", SECRET).update(String(a)).digest();
  const hb = crypto.createHmac("sha256", SECRET).update(String(b)).digest();
  return crypto.timingSafeEqual(ha, hb) && String(a).length > 0;
}

// Fingerprint of the role's current password (keyed, not reversible). Stored in the session so
// that changing a password on the server logs out every session made with the old one.
function passwordVersion(role) {
  return crypto.createHmac("sha256", SECRET).update(`pv:${role}:${PASSWORDS[role] || ""}`).digest("base64url").slice(0, 12);
}

const b64 = buf => Buffer.from(buf).toString("base64url");
function sign(payload) {
  const body = b64(JSON.stringify(payload));
  const mac = crypto.createHmac("sha256", SECRET).update(body).digest("base64url");
  return `${body}.${mac}`;
}
function verify(token) {
  if (!token || typeof token !== "string" || token.length > 1024) return null;
  const [body, mac] = token.split(".");
  if (!body || !mac) return null;
  const expected = crypto.createHmac("sha256", SECRET).update(body).digest("base64url");
  if (expected.length !== mac.length || !crypto.timingSafeEqual(Buffer.from(expected), Buffer.from(mac))) return null;
  try {
    const p = JSON.parse(Buffer.from(body, "base64url").toString("utf-8"));
    if (!p || (p.r !== "admin" && p.r !== "viewer") || typeof p.exp !== "number" || p.exp < Date.now()) return null;
    if (p.pv !== passwordVersion(p.r) || !PASSWORDS[p.r]) return null;
    return p;
  } catch (e) {
    return null;
  }
}

function readCookie(req, name) {
  const header = req.headers.cookie || "";
  for (const part of header.split(";")) {
    const i = part.indexOf("=");
    if (i > 0 && part.slice(0, i).trim() === name) return decodeURIComponent(part.slice(i + 1).trim());
  }
  return null;
}

function cookieHeader(value, maxAgeSec) {
  const parts = [`${COOKIE_NAME}=${value}`, "Path=/", "HttpOnly", "SameSite=Strict", `Max-Age=${maxAgeSec}`];
  if (IS_PROD) parts.push("Secure");
  return parts.join("; ");
}

function sessionOf(req) {
  return verify(readCookie(req, COOKIE_NAME));
}

// ---------------------------------------------------------------------------
// Login rate limiting: 5 failed attempts per IP per 15 minutes, 50 overall
// ---------------------------------------------------------------------------
const WINDOW_MS = 15 * 60 * 1000;
const failures = new Map();
let globalFailures = [];
function clientIp(req) {
  // Render puts the real client first in X-Forwarded-For
  const fwd = String(req.headers["x-forwarded-for"] || "").split(",")[0].trim();
  return fwd || (req.socket && req.socket.remoteAddress) || "unknown";
}
function isLimited(ip) {
  const now = Date.now();
  globalFailures = globalFailures.filter(t => now - t < WINDOW_MS);
  const list = (failures.get(ip) || []).filter(t => now - t < WINDOW_MS);
  failures.set(ip, list);
  return list.length >= 5 || globalFailures.length >= 50;
}
function recordFailure(ip) {
  const now = Date.now();
  failures.set(ip, [...(failures.get(ip) || []), now]);
  globalFailures.push(now);
  if (failures.size > 5000) failures.clear();
}

// ---------------------------------------------------------------------------
// Handlers and middleware
// ---------------------------------------------------------------------------
function login(req, res) {
  const ip = clientIp(req);
  if (isLimited(ip)) return res.status(429).json({ error: "Too many failed attempts. Try again in 15 minutes." });
  const password = String((req.body || {}).password || "");
  if (password.length > 200) return res.status(400).json({ error: "Password too long" });
  let role = null;
  if (PASSWORDS.admin && safeEqual(password, PASSWORDS.admin)) role = "admin";
  else if (PASSWORDS.viewer && safeEqual(password, PASSWORDS.viewer)) role = "viewer";
  if (!role) {
    recordFailure(ip);
    return res.status(401).json({ error: "Wrong password" });
  }
  failures.delete(ip);
  const now = Date.now();
  const token = sign({ r: role, pv: passwordVersion(role), iat: now, exp: now + SESSION_HOURS * 3600 * 1000, n: crypto.randomBytes(8).toString("hex") });
  res.setHeader("Set-Cookie", cookieHeader(token, SESSION_HOURS * 3600));
  res.json({ role, expiresInHours: SESSION_HOURS }); // the token itself is never in the body
}

function logout(req, res) {
  res.setHeader("Set-Cookie", cookieHeader("", 0));
  res.json({ ok: true });
}

function me(req, res) {
  const s = sessionOf(req);
  if (!s) return res.status(401).json({ error: "Not logged in" });
  res.json({ role: s.r, expiresAt: new Date(s.exp).toISOString() });
}

// Changes must come from this site: Origin (or Referer) host must equal Host.
// SameSite=Strict already blocks cross-site cookies; this is a second lock.
function sameOrigin(req) {
  const host = req.headers["x-forwarded-host"] || req.headers.host;
  const src = req.headers.origin || req.headers.referer;
  if (!src || !host) return false;
  try { return new URL(src).host === host; } catch (e) { return false; }
}

function requireRole(role) {
  return (req, res, next) => {
    const s = sessionOf(req);
    if (!s) return res.status(401).json({ error: "Login required" });
    if (role === "admin" && s.r !== "admin") return res.status(403).json({ error: "Admin login required for this action" });
    if (req.method !== "GET" && req.method !== "HEAD" && !sameOrigin(req)) return res.status(403).json({ error: "Request must come from the dashboard page" });
    req.session = s;
    next();
  };
}

// Scheduled sync: admin browser session, or the server-to-server SYNC_TOKEN
function requireSyncAccess(req, res, next) {
  const auth = String(req.headers.authorization || "");
  if (SYNC_TOKEN && auth.startsWith("Bearer ") && safeEqual(auth.slice(7), SYNC_TOKEN)) return next();
  return requireRole("admin")(req, res, next);
}

// Refresh Data: viewer/admin browser session (with CSRF lock), or SYNC_TOKEN
function requireRefreshAccess(req, res, next) {
  const auth = String(req.headers.authorization || "");
  if (SYNC_TOKEN && auth.startsWith("Bearer ") && safeEqual(auth.slice(7), SYNC_TOKEN)) return next();
  return requireRole("viewer")(req, res, next);
}

module.exports = {
  login, logout, me, requireViewer: requireRole("viewer"), requireAdmin: requireRole("admin"), requireSyncAccess, requireRefreshAccess,
  _internals: { sign, verify, safeEqual, sameOrigin, passwordVersion, COOKIE_NAME }
};
