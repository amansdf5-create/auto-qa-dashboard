const test = require("node:test");
const assert = require("node:assert/strict");
const crypto = require("crypto");
process.env.SESSION_SECRET = "s".repeat(40);
process.env.ADMIN_PASSWORD = "admin-password-456";
process.env.DASHBOARD_PASSWORD = "viewer-password-123";
const { _internals: a } = require("../server/auth");
const google = require("../server/googleAuth");

test("session tokens verify, and expire", () => {
  const now = Date.now();
  const ok = a.sign({ r: "viewer", pv: a.passwordVersion("viewer"), exp: now + 60000 });
  assert.equal(a.verify(ok).r, "viewer");
  const old = a.sign({ r: "viewer", pv: a.passwordVersion("viewer"), exp: now - 1 });
  assert.equal(a.verify(old), null);
});

test("forged, truncated or role-swapped tokens fail", () => {
  const t = a.sign({ r: "viewer", pv: a.passwordVersion("viewer"), exp: Date.now() + 60000 });
  const [body, mac] = t.split(".");
  const swapped = Buffer.from(JSON.stringify({ r: "admin", pv: a.passwordVersion("admin"), exp: Date.now() + 60000 })).toString("base64url");
  assert.equal(a.verify(`${swapped}.${mac}`), null);
  assert.equal(a.verify(body), null);
  assert.equal(a.verify(`${body}.${mac.slice(0, -2)}xx`), null);
  assert.equal(a.verify("x".repeat(5000)), null);
});

test("a session made before a password change is no longer valid", () => {
  const t = a.sign({ r: "viewer", pv: "old-version", exp: Date.now() + 60000 });
  assert.equal(a.verify(t), null);
});

test("same-origin check", () => {
  assert.equal(a.sameOrigin({ headers: { host: "x.com", origin: "https://x.com" } }), true);
  assert.equal(a.sameOrigin({ headers: { host: "x.com", origin: "https://evil.com" } }), false);
  assert.equal(a.sameOrigin({ headers: { host: "x.com" } }), false);
});

test("Google service account JWT is signed RS256 and verifies with the public key", () => {
  const { privateKey, publicKey } = crypto.generateKeyPairSync("rsa", { modulusLength: 2048 });
  const jwt = google._internals.signJwt({ email: "bot@proj.iam.gserviceaccount.com", key: privateKey.export({ type: "pkcs8", format: "pem" }) }, 1700000000);
  const [h, c, s] = jwt.split(".");
  assert.equal(JSON.parse(Buffer.from(h, "base64url")).alg, "RS256");
  const claims = JSON.parse(Buffer.from(c, "base64url"));
  assert.equal(claims.iss, "bot@proj.iam.gserviceaccount.com");
  assert.equal(claims.exp - claims.iat, 3600);
  assert.ok(crypto.createVerify("RSA-SHA256").update(`${h}.${c}`).verify(publicKey, Buffer.from(s, "base64url")));
});
