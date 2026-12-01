// End-to-end API checks. Needs `npm install` (express, multer, xlsx) and the committed
// cache/workbooks. Runs the real server on a random port.
const fs = require("fs");
const os = require("os");
const path = require("path");
process.env.DATA_DIR = fs.mkdtempSync(path.join(os.tmpdir(), "qa-api-"));
process.env.ADMIN_TOKEN = "test-token";
process.env.AUTO_SYNC_MINUTES = "0";
const test = require("node:test");
const assert = require("node:assert/strict");

let base, server;
test.before(async () => {
  const app = require("../server/index");
  await new Promise(r => { server = app.listen(0, "127.0.0.1", r); });
  base = `http://127.0.0.1:${server.address().port}`;
});
test.after(() => server && server.close());

const get = p => fetch(base + p).then(async r => ({ status: r.status, body: await r.json() }));
const post = (p, body, token) => fetch(base + p, {
  method: "POST",
  headers: { "Content-Type": "application/json", ...(token ? { "x-admin-token": token } : {}) },
  body: JSON.stringify(body || {})
}).then(async r => ({ status: r.status, body: await r.json() }));

test("all 14 segments load with no errors", async () => {
  const { status, body } = await get("/api/segments");
  assert.equal(status, 200);
  assert.equal(body.length, 14);
  for (const s of body) {
    assert.equal(s.error, null, `${s.id}: ${s.error}`);
    assert.ok(s.totalCalls > 0, s.id);
  }
});

test("PC Male November Pace/Rushing matches the spec arithmetic", async () => {
  const { body } = await get("/api/segment/pc-male/full");
  const idx = body.parameters.findIndex(p => p.name === "Pace/Rushing");
  const t = { tp: 0, tf: 0, ff: 0, fp: 0 };
  for (const c of body.calls) {
    if (!c[1].startsWith("2026-11")) continue;
    const [a, m] = c[6][idx];
    if (a === 1 && m === 1) t.tp++; else if (a === 2 && m === 2) t.tf++; else if (a === 2 && m === 1) t.ff++; else if (a === 1 && m === 2) t.fp++;
  }
  assert.equal(t.tp, 15);
  assert.equal(t.ff, 25);
  assert.equal(t.fp, 6);
  assert.ok(t.tf >= 219, `true fail ${t.tf}`);
});

test("dashboard and pipeline agree on every month row", async () => {
  const full = (await get("/api/segment/pc-male/full")).body;
  const pipe = (await get("/api/pipeline/data?segment=pc-male")).body;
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

test("write actions need the admin token", async () => {
  assert.equal((await post("/api/pipeline/config", { recall_threshold: 0.5 })).status, 401);
  assert.equal((await post("/api/pipeline/config", { recall_threshold: 0.5 }, "wrong")).status, 401);
  assert.equal((await post("/api/transcript-error/toggle", { segmentId: "pc-male", callId: "x" })).status, 401);
  assert.equal((await post("/api/segments/add", { id: "x" })).status, 401);
  const ok = await post("/api/pipeline/config", { recall_threshold: 0.91 }, "test-token");
  assert.equal(ok.status, 200);
  assert.equal(ok.body.config.recall_threshold, 0.91);
  await post("/api/pipeline/config/reset", {}, "test-token");
});

test("file paths from the browser are refused", async () => {
  assert.equal((await get("/api/sheets?file=../../etc/passwd")).status, 400);
  assert.equal((await get("/api/sheets?file=%2Fetc%2Fpasswd")).status, 400);
  const add = await post("/api/segments/add", { id: "evil", name: "e", sheetName: "s", fileName: "../server/index.js" }, "test-token");
  assert.equal(add.status, 400);
});

test("unknown segment and call return 404, not a crash", async () => {
  assert.equal((await get("/api/segment/nope/full")).status, 404);
  assert.equal((await get("/api/call/pc-male/not-a-call")).status, 404);
  assert.equal((await get("/api/nope")).status, 404);
});

test("sync status reports real state", async () => {
  const { body } = await get("/api/live-sheet/status");
  assert.equal(body.sheets.length, 5);
  assert.equal(body.autoSyncMinutes, 0);
  for (const s of body.sheets) assert.ok(["ok", "error", "never_synced"].includes(s.status));
});
