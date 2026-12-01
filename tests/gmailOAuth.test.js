// Gmail sign-in (OAuth) flow with Google's endpoints stubbed: no network.
const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("fs");
const os = require("os");
const path = require("path");
process.env.DATA_DIR = fs.mkdtempSync(path.join(os.tmpdir(), "qa-oauth-"));
process.env.SESSION_SECRET = "s".repeat(40);
process.env.GOOGLE_OAUTH_CLIENT_ID = "test-client.apps.googleusercontent.com";
process.env.GOOGLE_OAUTH_CLIENT_SECRET = "test-secret";
process.env.MAIL_FROM = "sender@traya.health";
process.env.RENDER_EXTERNAL_URL = "https://dash.example.com";
const oauth = require("../server/gmailOAuth");
const mailer = require("../server/mailer");

const idToken = claims => `x.${Buffer.from(JSON.stringify(claims)).toString("base64url")}.y`;
const realFetch = global.fetch;
function stubFetch(handler) {
  const calls = [];
  global.fetch = async (url, opts) => { calls.push({ url: String(url), opts }); return handler(String(url), opts); };
  return calls;
}
const json = (status, body) => ({ ok: status < 400, status, json: async () => body });
test.afterEach(() => { global.fetch = realFetch; oauth._internals.reset(); oauth.disconnect(); });

test("sign-in link: gmail.send scope, offline access, sender hint, redirect on this site", () => {
  const u = new URL(oauth.startUrl(null, "admin"));
  assert.equal(u.origin + u.pathname, "https://accounts.google.com/o/oauth2/v2/auth");
  assert.equal(u.searchParams.get("redirect_uri"), "https://dash.example.com/api/review/oauth/callback");
  assert.equal(u.searchParams.get("scope"), "openid email https://www.googleapis.com/auth/gmail.send");
  assert.equal(u.searchParams.get("access_type"), "offline");
  assert.equal(u.searchParams.get("login_hint"), "sender@traya.health");
  assert.ok(u.searchParams.get("state").length >= 32);
  assert.ok(!u.toString().includes("test-secret"));
});

test("callback: unknown or reused state is refused", async () => {
  await assert.rejects(oauth.handleCallback({ code: "c", state: "made-up" }), /expired or was already used/);
  const state = new URL(oauth.startUrl(null, "admin")).searchParams.get("state");
  stubFetch(() => json(200, { access_token: "at", refresh_token: "rt", expires_in: 3600, scope: "openid email https://www.googleapis.com/auth/gmail.send", id_token: idToken({ email: "sender@traya.health", email_verified: true }) }));
  await oauth.handleCallback({ code: "c", state });
  await assert.rejects(oauth.handleCallback({ code: "c", state }), /expired or was already used/);
});

test("callback: a different Google account is refused", async () => {
  const state = new URL(oauth.startUrl(null, "admin")).searchParams.get("state");
  stubFetch(() => json(200, { access_token: "at", refresh_token: "rt", expires_in: 3600, scope: "https://www.googleapis.com/auth/gmail.send", id_token: idToken({ email: "someone@traya.health", email_verified: true }) }));
  await assert.rejects(oauth.handleCallback({ code: "c", state }), /must go from sender@traya.health/);
  assert.equal(oauth.status().connected, false);
});

test("connect, store encrypted, send through Gmail API, refresh after expiry", async () => {
  const state = new URL(oauth.startUrl(null, "admin")).searchParams.get("state");
  stubFetch(() => json(200, { access_token: "at-1", refresh_token: "rt-secret", expires_in: 3600, scope: "openid email https://www.googleapis.com/auth/gmail.send", id_token: idToken({ email: "Sender@traya.health", email_verified: true }) }));
  const r = await oauth.handleCallback({ code: "code-1", state });
  assert.equal(r.email, "sender@traya.health");
  const onDisk = fs.readFileSync(path.join(process.env.DATA_DIR, "gmail_oauth_token.json"), "utf-8");
  assert.ok(!onDisk.includes("rt-secret"), "refresh token is encrypted at rest");
  assert.equal(oauth._internals.decrypt(r.enc).refreshToken, "rt-secret");
  assert.deepEqual([oauth.status().connected, mailer.status().transport, mailer.status().ready], [true, "gmail_oauth", true]);

  oauth._internals.reset(); // access token gone: next send must refresh
  const calls = stubFetch(url => url.includes("oauth2.googleapis.com/token") ? json(200, { access_token: "at-2", expires_in: 3600 }) : json(200, { id: "gmail-msg-1" }));
  const sent = await mailer.send({ to: [{ name: "Priya", email: "priya@example.com" }, { name: "Rohit", email: "rohit@example.com" }], subject: "S", text: "t", html: "<p>h</p>" });
  assert.equal(sent.id, "gmail-msg-1");
  assert.match(calls[0].opts.body, /grant_type=refresh_token/);
  assert.equal(calls[1].url, "https://gmail.googleapis.com/gmail/v1/users/me/messages/send");
  assert.equal(calls[1].opts.headers.Authorization, "Bearer at-2");
  const mime = Buffer.from(JSON.parse(calls[1].opts.body).raw, "base64url").toString();
  assert.match(mime, /^To: Priya <priya@example.com>, Rohit <rohit@example.com>$/m);
});

test("revoked access disconnects and asks to connect again", async () => {
  const state = new URL(oauth.startUrl(null, "admin")).searchParams.get("state");
  stubFetch(() => json(200, { access_token: "at", refresh_token: "rt", expires_in: 3600, scope: "https://www.googleapis.com/auth/gmail.send", id_token: idToken({ email: "sender@traya.health" }) }));
  await oauth.handleCallback({ code: "c", state });
  oauth._internals.reset();
  stubFetch(() => json(400, { error: "invalid_grant", error_description: "Token has been expired or revoked." }));
  await assert.rejects(oauth.getAccessToken(), /Connect Gmail again/);
  assert.equal(oauth.status().connected, false);
});

test("encrypted token from the GMAIL_TOKEN_ENC setting works after a restart", () => {
  const enc = oauth._internals.encrypt({ refreshToken: "rt-env", email: "sender@traya.health", at: "2026-12-01" });
  process.env.GMAIL_TOKEN_ENC = enc;
  try { assert.equal(oauth.status().connected, true); assert.equal(oauth.status().email, "sender@traya.health"); }
  finally { delete process.env.GMAIL_TOKEN_ENC; }
  process.env.GMAIL_TOKEN_ENC = enc.slice(0, -4) + "AAAA"; // tampered
  try { assert.equal(oauth.status().connected, false); } finally { delete process.env.GMAIL_TOKEN_ENC; }
});

test("OAuth works even before MAIL_FROM is explicitly configured", async () => {
  const prevFrom = process.env.MAIL_FROM;
  delete process.env.MAIL_FROM;
  try {
    assert.equal(mailer.status().transport, "gmail_oauth");
    assert.equal(mailer.status().ready, false);
    const state = new URL(oauth.startUrl(null, "admin")).searchParams.get("state");
    stubFetch(() => json(200, { access_token: "at-3", refresh_token: "rt-3", expires_in: 3600, scope: "openid email https://www.googleapis.com/auth/gmail.send", id_token: idToken({ email: "autoqa@traya.health", email_verified: true }) }));
    await oauth.handleCallback({ code: "c3", state });
    assert.equal(mailer.status().ready, true);
    assert.equal(mailer.status().from, "autoqa@traya.health");
  } finally {
    if (prevFrom === undefined) delete process.env.MAIL_FROM; else process.env.MAIL_FROM = prevFrom;
  }
});
