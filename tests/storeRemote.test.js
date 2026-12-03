// Remote state (Upstash REST) across restarts, against a fake Upstash server. Each "restart" is a
// fresh Node process, because store.js keeps module-level state.
const test = require("node:test");
const assert = require("node:assert/strict");
const http = require("http");
const fs = require("fs");
const os = require("os");
const path = require("path");
const { execFile } = require("child_process");

const STORE = path.join(__dirname, "..", "server", "store.js");

function fakeUpstash() {
  const db = {}; const state = { down: false };
  const srv = http.createServer((req, res) => {
    let body = ""; req.on("data", d => (body += d)); req.on("end", () => {
      if (state.down) { res.writeHead(503); return res.end("down"); }
      const [, op, key] = req.url.split("/");
      if (op === "get") return res.end(JSON.stringify({ result: db[decodeURIComponent(key)] ?? null }));
      if (op === "set") { db[decodeURIComponent(key)] = body; return res.end(JSON.stringify({ result: "OK" })); } // raw body is the value
      res.writeHead(404); res.end();
    });
  });
  return new Promise(ok => srv.listen(0, "127.0.0.1", () => ok({ url: `http://127.0.0.1:${srv.address().port}`, db, state, close: () => srv.close() })));
}

function runChild(url, code) {
  const env = { ...process.env, DATA_DIR: fs.mkdtempSync(path.join(os.tmpdir(), "st-")), UPSTASH_REDIS_REST_URL: url, UPSTASH_REDIS_REST_TOKEN: "t", UPSTASH_STATE_KEY: "k" };
  delete env.STATE_GIST_ID; delete env.GITHUB_STATE_TOKEN; delete env.GITHUB_TOKEN; delete env.NODE_OPTIONS;
  return new Promise((ok, bad) => execFile(process.execPath, ["-e", `const s=require(${JSON.stringify(STORE)});(async()=>{${code}})().catch(e=>{console.error(e);process.exit(1)})`], { env }, (e, out, err) => (e ? bad(new Error(err || e.message)) : ok(out.trim()))));
}
const settle = "await new Promise(r=>setTimeout(r,300)); await s.flush();";

test("saved settings come back after a restart", async () => {
  const up = await fakeUpstash();
  try {
    await runChild(up.url, `await s.init(); s.writeJson('qa_recipients.json',[{name:'A',email:'a@x.com',segments:['O3 Male']}]); s.writeJson('gmail_oauth_token.json',{enc:'v1.x'}); ${settle}`);
    assert.equal(typeof JSON.parse(up.db.k), "object", "stored as plain JSON, not a JSON string");
    const out = JSON.parse(await runChild(up.url, `await s.init(); console.log(JSON.stringify({qa:s.readJson('qa_recipients.json',null),tok:s.readJson('gmail_oauth_token.json',null)}));`).then(o => o.split("\n").pop()));
    assert.equal(out.qa[0].email, "a@x.com");
    assert.equal(out.tok.enc, "v1.x");
  } finally { up.close(); }
});

test("values saved by the old double-encoding are still read", async () => {
  const up = await fakeUpstash();
  try {
    up.db.k = JSON.stringify(JSON.stringify({ "qa_recipients.json": [{ name: "B", email: "b@x.com", segments: ["PC Male"] }] }));
    const out = (await runChild(up.url, `await s.init(); console.log(JSON.stringify(s.readJson('qa_recipients.json',null)));`)).split("\n").pop();
    assert.equal(JSON.parse(out)[0].email, "b@x.com");
  } finally { up.close(); }
});

test("remote unreachable at startup: a later save does not wipe the other settings", async () => {
  const up = await fakeUpstash();
  try {
    up.db.k = JSON.stringify({ "qa_recipients.json": [{ name: "A", email: "a@x.com", segments: ["O3 Male"] }], "gmail_oauth_token.json": { enc: "v1.x" } });
    up.state.down = true; // stays down for the whole run
    await runChild(up.url, `await s.init(); s.writeJson('sync_state.json',{x:1}); ${settle} console.log(s.remoteReady());`);
    const remote = JSON.parse(up.db.k);
    assert.deepEqual(Object.keys(remote).sort(), ["gmail_oauth_token.json", "qa_recipients.json"], "nothing was pushed while the remote copy was unread");
  } finally { up.close(); }
});
