const fs = require("fs");
const os = require("os");
const path = require("path");
const test = require("node:test");
const assert = require("node:assert/strict");

const TMP_DIR = fs.mkdtempSync(path.join(os.tmpdir(), "qa-store-"));
process.env.DATA_DIR = TMP_DIR;

const store = require("../server/store");

test.after(() => {
  fs.rmSync(TMP_DIR, { recursive: true, force: true });
  for (const k of ["STATE_GIST_ID", "GITHUB_STATE_TOKEN", "UPSTASH_REDIS_REST_URL", "UPSTASH_REDIS_REST_TOKEN"]) delete process.env[k];
});

test("GitHub Gist persistence hydrates on init and flushes writes and deletes", async () => {
  const realFetch = global.fetch;
  let remoteContent = JSON.stringify({
    "qa_recipients.json": [{ name: "Priya", email: "priya@traya.health", segments: ["O3 Male"] }]
  });
  const calls = [];
  global.fetch = async (url, opts = {}) => {
    calls.push({ url, method: opts.method || "GET" });
    if ((opts.method || "GET") === "GET") {
      return { ok: true, status: 200, json: async () => ({ files: { "auto_qa_dashboard_state.json": { content: remoteContent } } }) };
    }
    const parsed = JSON.parse(opts.body);
    remoteContent = parsed.files["auto_qa_dashboard_state.json"].content;
    return { ok: true, status: 200, json: async () => ({ ok: true }) };
  };

  process.env.STATE_GIST_ID = "gist123";
  process.env.GITHUB_STATE_TOKEN = "ghp_testtoken";
  try {
    assert.equal(store.persistenceMode(), "github_gist");
    assert.equal(store.PERSISTENT, true);
    const info = await store.init();
    assert.equal(info.restored, 1);
    assert.deepEqual(store.readJson("qa_recipients.json", []), [{ name: "Priya", email: "priya@traya.health", segments: ["O3 Male"] }]);

    store.writeJson("gmail_oauth_token.json", { enc: "v1.encrypted" });
    await store.flush();
    const snap = JSON.parse(remoteContent);
    assert.deepEqual(snap["gmail_oauth_token.json"], { enc: "v1.encrypted" });

    store.remove("gmail_oauth_token.json");
    await store.flush();
    assert.equal("gmail_oauth_token.json" in JSON.parse(remoteContent), false);
    assert.ok(calls.some(c => c.method === "PATCH"));
  } finally {
    global.fetch = realFetch;
    delete process.env.STATE_GIST_ID;
    delete process.env.GITHUB_STATE_TOKEN;
  }
});

test("Upstash Redis persistence hydrates on init and flushes updates", async () => {
  const realFetch = global.fetch;
  let stored = JSON.stringify({
    "review_email_template.json": { default: { subject: "From Upstash" }, bySegment: {} }
  });
  global.fetch = async (url, opts = {}) => {
    if (url.includes("/get/")) {
      return { ok: true, status: 200, json: async () => ({ result: stored }) };
    }
    if (url.includes("/set/")) {
      stored = opts.body; // Upstash keeps the raw request body as the value
      return { ok: true, status: 200, json: async () => ({ result: "OK" }) };
    }
    return { ok: false, status: 404 };
  };

  process.env.UPSTASH_REDIS_REST_URL = "https://example.upstash.io";
  process.env.UPSTASH_REDIS_REST_TOKEN = "upstash-token";
  try {
    assert.equal(store.persistenceMode(), "upstash_redis");
    const info = await store.init();
    assert.ok(info.restored >= 1);
    assert.equal(store.readJson("review_email_template.json", {}).default.subject, "From Upstash");

    store.writeJson("pipeline_config.json", { months_window: 4 });
    await store.flush();
    assert.equal(JSON.parse(stored)["pipeline_config.json"].months_window, 4);
  } finally {
    global.fetch = realFetch;
    delete process.env.UPSTASH_REDIS_REST_URL;
    delete process.env.UPSTASH_REDIS_REST_TOKEN;
  }
});
