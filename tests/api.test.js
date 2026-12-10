// End-to-end API checks. Needs `npm install` (express, multer, xlsx) and the committed
// cache/workbooks. Runs the real server on a random port.
const fs = require("fs");
const os = require("os");
const path = require("path");
const TMP_ROOT = fs.mkdtempSync(path.join(os.tmpdir(), "qa-api-"));
const TMP_DATA = path.join(TMP_ROOT, "data");
const TMP_DOWNLOADS = path.join(TMP_ROOT, "downloads");
const TMP_CACHE = path.join(TMP_ROOT, "compact_cache.json.gz");
fs.mkdirSync(TMP_DATA, { recursive: true });
fs.cpSync(path.join(__dirname, "..", "downloads"), TMP_DOWNLOADS, { recursive: true });
fs.copyFileSync(path.join(__dirname, "..", "server", "compact_cache.json.gz"), TMP_CACHE);
process.env.DATA_DIR = TMP_DATA;
process.env.DOWNLOADS_DIR = TMP_DOWNLOADS;
process.env.CACHE_FILE = TMP_CACHE;
process.env.DASHBOARD_PASSWORD = "viewer-password-123";
process.env.ADMIN_PASSWORD = "admin-password-456";
process.env.SYNC_TOKEN = "sync-token-789-abcdefgh";
process.env.SESSION_SECRET = "x".repeat(40);
process.env.AUTO_SYNC_MINUTES = "0";
const test = require("node:test");
const assert = require("node:assert/strict");

let base, server, host;
test.before(async () => {
  const app = require("../server/index");
  await new Promise(r => { server = app.listen(0, "127.0.0.1", r); });
  host = `127.0.0.1:${server.address().port}`;
  base = `http://${host}`;
});
test.after(() => {
  if (server) server.close();
  fs.rmSync(TMP_ROOT, { recursive: true, force: true });
});

async function call(method, p, { body, cookie, origin = true, headers = {} } = {}) {
  const res = await fetch(base + p, {
    method,
    headers: { ...(body ? { "Content-Type": "application/json" } : {}), ...(origin ? { Origin: base } : {}), ...(cookie ? { Cookie: cookie } : {}), ...headers },
    body: body ? JSON.stringify(body) : undefined
  });
  let json = null;
  try { json = await res.json(); } catch (e) { /* not json */ }
  return { status: res.status, body: json, headers: res.headers };
}
async function login(password) {
  const r = await call("POST", "/api/auth/login", { body: { password } });
  const set = r.headers.get("set-cookie") || "";
  return { ...r, set, cookie: set.split(";")[0] };
}

test("every data endpoint needs a login", async () => {
  for (const p of ["/api/segments", "/api/segment/pc-male/full", "/api/pipeline/data?segment=pc-male", "/api/live-sheet/status", "/api/pipeline/config", "/api/call/pc-male/x"]) {
    assert.equal((await call("GET", p)).status, 401, p);
  }
  const health = await call("GET", "/api/health");
  assert.deepEqual(health.body, { status: "ok" });
});

test("login sets an HttpOnly, SameSite=Strict cookie and never returns the token in the body", async () => {
  const r = await login("viewer-password-123");
  assert.equal(r.status, 200);
  assert.match(r.set, /HttpOnly/);
  assert.match(r.set, /SameSite=Strict/);
  assert.deepEqual(Object.keys(r.body).sort(), ["expiresInHours", "role"]);
  assert.equal(r.body.role, "viewer");
  assert.ok(!JSON.stringify(r.body).includes(r.cookie.split("=")[1]));
});

test("wrong passwords are rejected and rate limited", async () => {
  const ip = { "X-Forwarded-For": "203.0.113.9" };
  for (let i = 0; i < 5; i++) assert.equal((await call("POST", "/api/auth/login", { body: { password: "nope" + i }, headers: ip })).status, 401);
  assert.equal((await call("POST", "/api/auth/login", { body: { password: "viewer-password-123" }, headers: ip })).status, 429);
});

test("login from another site is refused", async () => {
  const r = await call("POST", "/api/auth/login", { body: { password: "viewer-password-123" }, origin: false, headers: { Origin: "https://evil.example" } });
  assert.equal(r.status, 403);
});

test("a tampered cookie is rejected", async () => {
  const { cookie } = await login("viewer-password-123");
  const [name, value] = cookie.split("=");
  const [body, mac] = value.split(".");
  const forged = Buffer.from(JSON.stringify({ ...JSON.parse(Buffer.from(body, "base64url")), r: "admin" })).toString("base64url");
  assert.equal((await call("GET", "/api/segments", { cookie: `${name}=${forged}.${mac}` })).status, 401);
});

test("viewer can only view vertical accuracy, refresh data, and is refused other views/links", async () => {
  const { cookie } = await login("viewer-password-123");
  const segs = await call("GET", "/api/segments", { cookie });
  assert.equal(segs.status, 200);
  assert.equal(segs.body.length, 14);
  assert.ok(segs.body.every(s => !("sheetUrl" in s)));
  assert.equal((await call("GET", "/api/segment/pc-male/full", { cookie })).status, 200);
  const st = await call("GET", "/api/live-sheet/status", { cookie });
  assert.equal(st.status, 200);
  assert.ok(st.body.sheets.every(s => !("url" in s)));
  const ref = await call("POST", "/api/live-sheet/sync?async=1", { cookie });
  assert.equal(ref.status, 200);
  assert.equal(ref.body.syncing, true);
  for (let i = 0; i < 60; i++) {
    const s = await call("GET", "/api/live-sheet/status", { cookie });
    if (!s.body.syncing) break;
    await new Promise(res => setTimeout(res, 1000));
  }
  assert.equal((await call("GET", "/api/call/pc-male/x", { cookie })).status, 403);
  assert.equal((await call("GET", "/api/pipeline/config", { cookie })).status, 403);
  assert.equal((await call("GET", "/api/pipeline/data?segment=pc-male", { cookie })).status, 403);
  assert.equal((await call("POST", "/api/pipeline/config", { cookie, body: { recall_threshold: 0.5 } })).status, 403);
  assert.equal((await call("GET", "/api/sheet-links", { cookie })).status, 403);
  assert.equal((await call("GET", "/api/sheets?file=Presales.xlsx", { cookie })).status, 403);
  assert.equal((await uploadDump(cookie)).status, 403);
});

test("admin changes need the dashboard as origin (CSRF lock)", async () => {
  const { cookie } = await login("admin-password-456");
  assert.equal((await call("POST", "/api/pipeline/config", { cookie, body: { recall_threshold: 0.91 }, origin: false })).status, 403);
  const ok = await call("POST", "/api/pipeline/config", { cookie, body: { recall_threshold: 0.91 } });
  assert.equal(ok.status, 200);
  assert.equal(ok.body.config.recall_threshold, 0.91);
  await call("POST", "/api/pipeline/config/reset", { cookie });
});

test("all 14 segments load with no errors", async () => {
  const { cookie } = await login("admin-password-456");
  const { body } = await call("GET", "/api/segments", { cookie });
  for (const s of body) {
    assert.equal(s.error, null, `${s.id}: ${s.error}`);
    assert.ok(s.totalCalls > 0, s.id);
  }
});

test("PC Male November Pace/Rushing matches the spec arithmetic", async () => {
  const { cookie } = await login("viewer-password-123");
  const { body } = await call("GET", "/api/segment/pc-male/full", { cookie });
  const idx = body.parameters.findIndex(p => p.name === "Pace/Rushing");
  const t = { tp: 0, tf: 0, ff: 0, fp: 0 };
  for (const c of body.calls) {
    if (!c[1].startsWith("2026-11")) continue;
    const [a, m] = c[6][idx];
    if (a === 1 && m === 1) t.tp++; else if (a === 2 && m === 2) t.tf++; else if (a === 2 && m === 1) t.ff++; else if (a === 1 && m === 2) t.fp++;
  }
  assert.ok(t.tp >= 15, `true pass ${t.tp}`);
  assert.ok(t.ff >= 25, `false fail ${t.ff}`);
  assert.ok(t.fp >= 6, `false pass ${t.fp}`);
  assert.ok(t.tf >= 219, `true fail ${t.tf}`);
});

test("dashboard and pipeline agree on every month row", async () => {
  const { cookie } = await login("admin-password-456");
  const full = (await call("GET", "/api/segment/pc-male/full", { cookie })).body;
  const pipe = (await call("GET", "/api/pipeline/data?segment=pc-male", { cookie })).body;
  const idx = Object.fromEntries(full.parameters.map((p, i) => [p.name, i]));
  for (const row of pipe.agg_month) {
    let tp = 0, ff = 0;
    for (const c of full.calls) {
      if (!c[1].startsWith(row.month_key)) continue;
      const [a, m] = c[6][idx[row.param]];
      if (a === 1 && m === 1) tp++;
      if (a === 2 && m === 1) ff++;
    }
    assert.equal(tp, row.true_pass, `${row.param} ${row.month_key}`);
    assert.equal(ff, row.false_fail, `${row.param} ${row.month_key}`);
  }
  for (const k of ["run_meta", "agg_week", "agg_month", "param_status", "failures", "repetitive_all_weeks"]) assert.ok(pipe[k], k);
});

test("file paths from the browser are refused", async () => {
  const { cookie } = await login("admin-password-456");
  assert.equal((await call("GET", "/api/sheets?file=../../etc/passwd", { cookie })).status, 400);
  assert.equal((await call("GET", "/api/sheets?file=%2Fetc%2Fpasswd", { cookie })).status, 400);
  const add = await call("POST", "/api/segments/add", { cookie, body: { id: "evil", name: "e", sheetName: "s", fileName: "../server/index.js" } });
  assert.equal(add.status, 400);
  const relink = await call("POST", "/api/segments/add", { cookie, body: { id: "evil2", name: "e", sheetName: "PC Male - Entire Parameter wise", fileName: "PC_Male.xlsx", sheetUrl: "https://docs.google.com/spreadsheets/d/abc123/edit" } });
  assert.equal(relink.status, 400);
});

test("sync job token works only as a Bearer header and returns a summary only", async () => {
  assert.equal((await call("POST", "/api/live-sheet/sync", { origin: false, headers: { Authorization: "Bearer wrong" } })).status, 401);
  // (A real sync would call Google; this only checks the token is accepted)
  const r = await call("POST", "/api/live-sheet/sync", { origin: false, headers: { Authorization: "Bearer sync-token-789-abcdefgh" } });
  assert.notEqual(r.status, 401);
  if (r.status === 200) assert.ok(!("syncedSheets" in r.body));
});

test("async sync returns immediately with syncing status and completes cleanly", async () => {
  const { cookie } = await login("admin-password-456");
  const t0 = Date.now();
  const r = await call("POST", "/api/live-sheet/sync?async=1", { cookie });
  assert.equal(r.status, 200);
  assert.equal(r.body.syncing, true);
  assert.ok(Date.now() - t0 < 2000, "async sync took too long to return");
  // Wait for background sync to finish before server closes
  for (let i = 0; i < 60; i++) {
    const st = await call("GET", "/api/live-sheet/status", { cookie });
    if (!st.body.syncing) break;
    await new Promise(res => setTimeout(res, 1000));
  }
});

test("API responses are never cached and carry a strict Content Security Policy", async () => {
  const { cookie } = await login("viewer-password-123");
  const r = await call("GET", "/api/segments", { cookie });
  assert.equal(r.headers.get("cache-control"), "no-store");
  assert.match(r.headers.get("content-security-policy"), /connect-src 'self'/);
  assert.equal(r.headers.get("x-frame-options"), "DENY");
});

test("unknown segment and call return 404, not a crash", async () => {
  const { cookie } = await login("admin-password-456");
  assert.equal((await call("GET", "/api/segment/nope/full", { cookie })).status, 404);
  assert.equal((await call("GET", "/api/call/pc-male/not-a-call", { cookie })).status, 404);
  assert.equal((await call("GET", "/api/nope", { cookie })).status, 404);
});

// ---------------------------------------------------------------------------
// Parameter Summary (dump analyser)
// ---------------------------------------------------------------------------
const DUMP = [
  "call_id,evaluated_at,agent_name,template,Opening > Greeting,Opening > Name,Tone",
  "1,2026-11-28 10:00,Asha,O1,Pass,Fail,Pass",
  "2,2026-11-28 11:00,Asha,O1,Pass,Pass,Fail",
  "3,2026-11-29 11:00,Ravi,O2,NA,NA,NA"
].join("\n");

async function uploadDump(cookie, body = DUMP, name = "dump.csv", origin = true) {
  const res = await fetch(`${base}/api/dump/upload?name=${encodeURIComponent(name)}`, {
    method: "POST",
    headers: { "Content-Type": "application/octet-stream", ...(origin ? { Origin: base } : {}), ...(cookie ? { Cookie: cookie } : {}) },
    body
  });
  return { status: res.status, body: await res.json().catch(() => null), headers: res.headers };
}

test("dump upload needs an admin login and the dashboard as origin", async () => {
  assert.equal((await uploadDump(null)).status, 401);
  const viewer = await login("viewer-password-123");
  assert.equal((await uploadDump(viewer.cookie)).status, 403);
  const { cookie } = await login("admin-password-456");
  assert.equal((await uploadDump(cookie, DUMP, "dump.csv", false)).status, 403);
});

test("dump upload returns per-parameter counts with rolled-up sub-parameters", async () => {
  const { cookie } = await login("admin-password-456");
  const r = await uploadDump(cookie);
  assert.equal(r.status, 200);
  assert.equal(r.body.layout, "wide");
  assert.equal(r.body.meta.calls, 3);
  const o = r.body.summary.parameters.find(p => p.name === "Opening");
  assert.deepEqual([o.pass, o.fail, o.na], [1, 1, 1]);
  assert.match(r.headers.get("server-timing") || "", /parse;dur=\d+/);
  assert.equal(r.headers.get("cache-control"), "no-store");
});

test("dump summary filters, breakdown, export and delete", async () => {
  const { cookie } = await login("admin-password-456");
  const { body } = await uploadDump(cookie);
  const id = body.id;
  const byAgent = await call("GET", `/api/dump/${id}/summary?groupBy=agent&agent=Asha`, { cookie });
  assert.equal(byAgent.status, 200);
  assert.equal(byAgent.body.calls, 2);
  assert.deepEqual(byAgent.body.groups.map(g => g.key), ["Asha"]);
  const csv = await fetch(`${base}/api/dump/${id}/export.csv`, { headers: { Cookie: cookie } });
  assert.equal(csv.status, 200);
  assert.match(csv.headers.get("content-disposition"), /attachment; filename="dump_parameter_summary.csv"/);
  assert.match(await csv.text(), /Opening,2,1,1,1,0,3/);
  assert.equal((await call("DELETE", `/api/dump/${id}`, { cookie })).status, 200);
  assert.equal((await call("GET", `/api/dump/${id}/summary`, { cookie })).status, 404);
});

test("an analysis is private to the session that uploaded it", async () => {
  const a = await login("admin-password-456");
  const b = await login("admin-password-456");
  const { body } = await uploadDump(a.cookie);
  assert.equal((await call("GET", `/api/dump/${body.id}/summary`, { cookie: b.cookie })).status, 404);
  assert.equal((await call("GET", `/api/dump/${body.id}/summary`, { cookie: a.cookie })).status, 200);
});

test("bad dump files get a clear error, not a crash", async () => {
  const { cookie } = await login("admin-password-456");
  const r1 = await uploadDump(cookie, "name,city\nA,Pune\n");
  assert.equal(r1.status, 400);
  assert.match(r1.body.error, /parameter columns/);
  const r2 = await uploadDump(cookie, Buffer.from([0, 1, 2, 3, 0, 5]), "x.bin");
  assert.equal(r2.status, 400);
  const r3 = await uploadDump(cookie, "", "empty.csv");
  assert.equal(r3.status, 400);
});

// ---------------------------------------------------------------------------
// Daily fail review emails
// ---------------------------------------------------------------------------
const { startFakeSmtp } = require("./helpers/fakeSmtp");
const REVIEW_DUMP = (() => {
  const head = "evaluation_id,call_id,agent_name,group_code,evaluated_at,qa_score,is_critical_fail,Tone,Probing";
  const d = "Sun Nov 29 2026 10:00:00 GMT+0000 (Coordinated Universal Time)";
  const rows = [];
  for (let i = 0; i < 12; i++) rows.push(`e${i},vce-${i},Agent,O3_MALE_PROBEG,${d},50,false,${i < 6 ? "0.00 / 0P / 1F / 0NA" : "5.00 / 1P / 0F / 0NA"},4.00 / 1P / 0F / 0NA`);
  return [head, ...rows].join("\n");
})();

test("review emails are admin only", async () => {
  const admin = await login("admin-password-456");
  const up = await uploadDump(admin.cookie, REVIEW_DUMP, "export.csv");
  const { cookie } = await login("viewer-password-123");
  assert.equal((await call("GET", "/api/review/recipients", { cookie })).status, 403);
  assert.equal((await call("GET", `/api/dump/${up.body.id}/summary`, { cookie })).status, 403);
  assert.equal((await call("POST", `/api/dump/${up.body.id}/review/preview`, { cookie, body: { date: "2026-11-29" } })).status, 403);
  assert.equal((await call("POST", "/api/review/send", { cookie, body: { previewId: "x" } })).status, 403);
});

test("QA list is validated and saved", async () => {
  const { cookie } = await login("admin-password-456");
  const bad = await call("POST", "/api/review/recipients", { cookie, body: { recipients: [{ name: "A", email: "nope", segments: ["O3 Male"] }] } });
  assert.equal(bad.status, 400);
  const ok = await call("POST", "/api/review/recipients", { cookie, body: { recipients: [{ name: "Priya Shah", email: "priya@example.com", segments: ["O3 Male"] }, { name: "Rohit Rao", email: "rohit@example.com", segments: "O3_MALE_PROBEG" }] } });
  assert.equal(ok.status, 200);
  assert.equal((await call("GET", "/api/review/recipients", { cookie })).body.recipients.length, 2);
});

test("preview, send, duplicate guard and send log", async () => {
  const { cookie } = await login("admin-password-456");
  const up = await uploadDump(cookie, REVIEW_DUMP, "export.csv");
  const id = up.body.id;
  const days = await call("GET", `/api/dump/${id}/review/days`, { cookie });
  assert.deepEqual(days.body.days, [{ date: "2026-11-29", calls: 12 }]);

  // not set up yet: preview works, send refuses
  delete process.env.MAIL_FROM; delete process.env.SMTP_PASS; delete process.env.MAIL_TRANSPORT;
  let pv = await call("POST", `/api/dump/${id}/review/preview`, { cookie, body: { date: "2026-11-29", topN: 5, minEvaluated: 10 } });
  assert.equal(pv.status, 200);
  assert.equal(pv.body.mail.ready, false);
  assert.deepEqual(pv.body.segments[0].topParameters.map(t => t.name), ["Tone"]);
  assert.equal(pv.body.emails.length, 1);
  assert.equal(pv.body.emails[0].calls, 6);
  assert.deepEqual(pv.body.emails[0].to.map(t => t.email), ["priya@example.com", "rohit@example.com"]);
  assert.equal((await call("POST", "/api/review/send", { cookie, body: { previewId: pv.body.previewId } })).status, 400);

  // with a mail server
  const smtp = await startFakeSmtp({ password: "app-pass" });
  Object.assign(process.env, { MAIL_FROM: "sender@traya.health", MAIL_TRANSPORT: "smtp", SMTP_HOST: "127.0.0.1", SMTP_PORT: String(smtp.port), SMTP_USER: "sender@traya.health", SMTP_PASS: "app-pass" });
  try {
    pv = await call("POST", `/api/dump/${id}/review/preview`, { cookie, body: { date: "2026-11-29" } });
    assert.equal(pv.body.mail.ready, true);
    const sent = await call("POST", "/api/review/send", { cookie, body: { previewId: pv.body.previewId } });
    assert.equal(sent.status, 200);
    assert.equal(sent.body.sent, 1);
    assert.deepEqual(smtp.messages[0].to.sort(), ["priya@example.com", "rohit@example.com"]);
    assert.match(smtp.messages[0].data, /Subject: Auto QA fails to review: O3 Male, 29 November 2026 \(6 calls\)/);
    // the same preview cannot be sent twice
    assert.equal((await call("POST", "/api/review/send", { cookie, body: { previewId: pv.body.previewId } })).status, 404);
    // same day and segment again needs force
    pv = await call("POST", `/api/dump/${id}/review/preview`, { cookie, body: { date: "2026-11-29" } });
    assert.equal(pv.body.alreadySent.length, 1);
    assert.equal((await call("POST", "/api/review/send", { cookie, body: { previewId: pv.body.previewId } })).status, 409);
    assert.equal((await call("POST", "/api/review/send", { cookie, body: { previewId: pv.body.previewId, force: true } })).status, 200);
    const log = await call("GET", "/api/review/log", { cookie });
    assert.equal(log.body.log.filter(l => l.status === "sent").length, 2);
  } finally {
    smtp.close();
    for (const k of ["MAIL_FROM", "MAIL_TRANSPORT", "SMTP_HOST", "SMTP_PORT", "SMTP_USER", "SMTP_PASS"]) delete process.env[k];
  }
});

test("Gmail connect: start needs admin, callback without a valid state is refused", async () => {
  const viewer = await login("viewer-password-123");
  assert.equal((await call("GET", "/api/review/oauth/start", { cookie: viewer.cookie })).status, 403);
  const bad = await fetch(base + "/api/review/oauth/callback?code=x&state=forged");
  assert.equal(bad.status, 400);
  assert.match(await bad.text(), /expired or was already used/);
  const { cookie } = await login("admin-password-456");
  const st = await call("GET", "/api/review/mail-status", { cookie });
  assert.match(st.body.redirectUri, /\/api\/review\/oauth\/callback$/);
});

test("single-segment send keeps preview alive for remaining segments and allows segment filter", async () => {
  const { cookie } = await login("admin-password-456");
  const twoSegCsv = [
    "evaluation_id,call_id,agent_name,group_code,evaluated_at,qa_score,is_critical_fail,Tone",
    ...[1, 2, 3].map(i => `e${i},c-o3-${i},A,O3_MALE_PROBEG,2026-11-30,50,false,${i === 1 ? "0.00 / 0P / 1F / 0NA" : "2.00 / 1P / 0F / 0NA"}`),
    ...[1, 2, 3].map(i => `p${i},c-pc-${i},B,PC_MALE,2026-11-30,50,false,${i === 1 ? "0.00 / 0P / 1F / 0NA" : "2.00 / 1P / 0F / 0NA"}`)
  ].join("\n");
  await call("POST", "/api/review/recipients", { cookie, body: { recipients: [
    { name: "Priya", email: "priya@example.com", segments: ["O3 Male"] },
    { name: "Rohit", email: "rohit@example.com", segments: ["PC Male"] }
  ] } });
  const up = await uploadDump(cookie, twoSegCsv, "two-seg.csv");
  const days = await call("GET", `/api/dump/${up.body.id}/review/days`, { cookie });
  assert.equal(days.body.segments.length, 2);

  const filtered = await call("POST", `/api/dump/${up.body.id}/review/preview`, { cookie, body: { date: "2026-11-30", segment: "PC_MALE", minEvaluated: 1 } });
  assert.equal(filtered.body.emails.length, 1);
  assert.equal(filtered.body.emails[0].segment, "PC Male");

  const smtp = await startFakeSmtp({ password: "app-pass" });
  Object.assign(process.env, { MAIL_FROM: "sender@traya.health", MAIL_TRANSPORT: "smtp", SMTP_HOST: "127.0.0.1", SMTP_PORT: String(smtp.port), SMTP_USER: "sender@traya.health", SMTP_PASS: "app-pass" });
  try {
    const pv = await call("POST", `/api/dump/${up.body.id}/review/preview`, { cookie, body: { date: "2026-11-30", minEvaluated: 1 } });
    assert.equal(pv.body.emails.length, 2);
    const first = await call("POST", "/api/review/send", { cookie, body: { previewId: pv.body.previewId, segmentCodes: ["O3_MALE_PROBEG"] } });
    assert.equal(first.status, 200);
    assert.equal(first.body.sent, 1);
    assert.equal(first.body.remaining, 1);

    // Remaining segment still sendable with the same previewId
    const second = await call("POST", "/api/review/send", { cookie, body: { previewId: pv.body.previewId, segmentCodes: ["PC_MALE"] } });
    assert.equal(second.status, 200);
    assert.equal(second.body.sent, 1);
    assert.equal(second.body.remaining, 0);

    // Unforced resend is blocked by duplicate guard; explicit edit + resend still works on the live preview
    assert.equal((await call("POST", "/api/review/send", { cookie, body: { previewId: pv.body.previewId, segmentCodes: ["PC_MALE"] } })).status, 409);
    const editedAfter = await call("POST", `/api/review/preview/${pv.body.previewId}/email`, {
      cookie,
      body: { segmentCode: "PC_MALE", subject: "Updated PC Male Subject" }
    });
    assert.equal(editedAfter.status, 200);
    const resend = await call("POST", "/api/review/send", { cookie, body: { previewId: pv.body.previewId, segmentCodes: ["PC_MALE"], force: true } });
    assert.equal(resend.status, 200);
    assert.equal(resend.body.sent, 1);
    assert.match(smtp.messages[2].data, /Subject: Updated PC Male Subject/);

    // Staggered single-sheet sync and status metadata
    const st = await call("GET", "/api/live-sheet/status", { cookie });
    assert.equal(typeof st.body.dataVersion, "number");
    assert.ok(st.body.persistenceMode);
    const nextSync = await call("POST", "/api/live-sheet/sync?mode=next", { cookie });
    assert.equal(nextSync.status, 200);
    assert.equal(nextSync.body.syncedSheets.length, 1);
  } finally {
    smtp.close();
    for (const k of ["MAIL_FROM", "MAIL_TRANSPORT", "SMTP_HOST", "SMTP_PORT", "SMTP_USER", "SMTP_PASS"]) delete process.env[k];
  }
});

test("email template customization and per-email draft override before sending", async () => {
  const { cookie } = await login("admin-password-456");
  const csv = [
    "evaluation_id,call_id,agent_name,group_code,evaluated_at,qa_score,is_critical_fail,Tone",
    ...[1, 2].map(i => `e${i},c-o3-${i},AgentX,O3_MALE_PROBEG,2026-12-01,50,false,${i === 1 ? "0.00 / 0P / 1F / 0NA" : "2.00 / 1P / 0F / 0NA"}`)
  ].join("\n");
  await call("POST", "/api/review/recipients", { cookie, body: { recipients: [{ name: "Priya", email: "priya@example.com", segments: ["O3 Male"] }] } });
  const up = await uploadDump(cookie, csv, "tpl.csv");

  const savedTpl = await call("POST", "/api/review/template", { cookie, body: { template: { subject: "Custom {{segment}} ({{calls}})", greeting: "Hey team," } } });
  assert.equal(savedTpl.status, 200);
  assert.equal(savedTpl.body.template.greeting, "Hey team,");

  const smtp = await startFakeSmtp({ password: "app-pass" });
  Object.assign(process.env, { MAIL_FROM: "sender@traya.health", MAIL_TRANSPORT: "smtp", SMTP_HOST: "127.0.0.1", SMTP_PORT: String(smtp.port), SMTP_USER: "sender@traya.health", SMTP_PASS: "app-pass" });
  try {
    const pv = await call("POST", `/api/dump/${up.body.id}/review/preview`, { cookie, body: { date: "2026-12-01", minEvaluated: 1 } });
    assert.equal(pv.body.emails[0].subject, "Custom O3 Male (1)");
    assert.equal(pv.body.emails[0].draftFields.greeting, "Hey team,");

    // Per-email override right before send
    const edited = await call("POST", `/api/review/preview/${pv.body.previewId}/email`, {
      cookie,
      body: { segmentCode: "O3_MALE_PROBEG", subject: "Final Subject Override", note: "Priority check", tableMode: "per_call" }
    });
    assert.equal(edited.status, 200);
    assert.equal(edited.body.email.subject, "Final Subject Override");
    assert.equal(edited.body.email.draftFields.tableMode, "per_call");

    const sent = await call("POST", "/api/review/send", { cookie, body: { previewId: pv.body.previewId, segmentCodes: ["O3_MALE_PROBEG"] } });
    assert.equal(sent.status, 200);
    assert.match(smtp.messages[0].data, /Subject: Final Subject Override/);
  } finally {
    smtp.close();
    for (const k of ["MAIL_FROM", "MAIL_TRANSPORT", "SMTP_HOST", "SMTP_PORT", "SMTP_USER", "SMTP_PASS"]) delete process.env[k];
    await call("POST", "/api/review/template", { cookie, body: { reset: true } });
  }
});

test("vertical accuracy report supports To/CC/BCC config, preview, manual send, and scheduled auth", async () => {
  const viewer = await login("viewer-password-123");
  assert.equal((await call("GET", "/api/vertical-report/config", { cookie: viewer.cookie })).status, 403);
  assert.equal((await call("POST", "/api/vertical-report/send", { cookie: viewer.cookie, body: {} })).status, 403);

  const { cookie } = await login("admin-password-456");
  const cfgRes = await call("GET", "/api/vertical-report/config", { cookie });
  assert.equal(cfgRes.status, 200);
  assert.ok(cfgRes.body.dates.length > 0);
  const sampleDate = cfgRes.body.dates[0].date;

  const saved = await call("POST", "/api/vertical-report/config", {
    cookie,
    body: {
      recipients: [
        { name: "Direct", email: "direct@example.com", type: "to" },
        { name: "Copy", email: "copy@example.com", type: "cc" },
        { name: "Blind", email: "blind@example.com", type: "bcc" }
      ],
      schedule: { enabled: true, hourIst: 20, minuteIst: 0 },
      minSideAudits: 1
    }
  });
  assert.equal(saved.status, 200);
  assert.equal(saved.body.config.recipients.length, 3);

  const pv = await call("POST", "/api/vertical-report/preview", { cookie, body: { date: sampleDate, minSideAudits: 1 } });
  assert.equal(pv.status, 200);
  assert.ok(pv.body.report.totalCalls > 0);
  assert.match(pv.body.html, /Top 5 Low Recall/);
  assert.match(pv.body.html, /Top 5 Low Specificity/);

  const smtp = await startFakeSmtp({ password: "app-pass" });
  Object.assign(process.env, { MAIL_FROM: "sender@traya.health", MAIL_TRANSPORT: "smtp", SMTP_HOST: "127.0.0.1", SMTP_PORT: String(smtp.port), SMTP_USER: "sender@traya.health", SMTP_PASS: "app-pass" });
  try {
    const sent = await call("POST", "/api/vertical-report/send", { cookie, body: { date: sampleDate } });
    assert.equal(sent.status, 200);
    assert.equal(sent.body.ok, true);
    assert.deepEqual(smtp.messages[0].to.sort(), ["blind@example.com", "copy@example.com", "direct@example.com"]);

    // SYNC_TOKEN bearer auth works for scheduled endpoint
    assert.equal((await call("POST", "/api/vertical-report/scheduled", { origin: false })).status, 401);
    const sched = await call("POST", "/api/vertical-report/scheduled?sync=0", { origin: false, headers: { Authorization: "Bearer sync-token-789-abcdefgh" } });
    assert.equal(sched.status, 200);
    assert.equal(sched.body.ok, true);
  } finally {
    smtp.close();
    for (const k of ["MAIL_FROM", "MAIL_TRANSPORT", "SMTP_HOST", "SMTP_PORT", "SMTP_USER", "SMTP_PASS"]) delete process.env[k];
  }
});


test("two Send clicks at the same moment send the email once", async () => {
  const { startFakeSmtp } = require("./helpers/fakeSmtp");
  const { cookie } = await login("admin-password-456");
  await call("POST", "/api/review/recipients", { cookie, body: { recipients: [{ name: "Priya Shah", email: "priya@example.com", segments: ["O3 Male"] }] } });
  const up = await uploadDump(cookie, REVIEW_DUMP.replace(/2026/g, "2026"), "race.csv");
  const smtp = await startFakeSmtp({ password: "app-pass" });
  Object.assign(process.env, { MAIL_FROM: "sender@traya.health", MAIL_TRANSPORT: "smtp", SMTP_HOST: "127.0.0.1", SMTP_PORT: String(smtp.port), SMTP_USER: "sender@traya.health", SMTP_PASS: "app-pass" });
  try {
    const pv = await call("POST", `/api/dump/${up.body.id}/review/preview`, { cookie, body: { date: "2026-11-29" } });
    const code = pv.body.emails[0].segmentCode;
    const [a, b] = await Promise.all([1, 2].map(() => call("POST", "/api/review/send", { cookie, body: { previewId: pv.body.previewId, segmentCode: code, force: true } })));
    assert.deepEqual([a.status, b.status].sort(), [200, 409]);
    assert.equal(smtp.messages.length, 1);
  } finally {
    smtp.close();
    for (const k of ["MAIL_FROM", "MAIL_TRANSPORT", "SMTP_HOST", "SMTP_PORT", "SMTP_USER", "SMTP_PASS"]) delete process.env[k];
  }
});

test("mobile app screen is served at /m with the same security headers", async () => {
  const res = await fetch(base + "/m");
  assert.equal(res.status, 200);
  assert.match(res.headers.get("content-type") || "", /text\/html/);
  assert.match(await res.text(), /mobile\.js/);
  assert.ok(!/unsafe-eval/.test(res.headers.get("content-security-policy") || ""));
});
