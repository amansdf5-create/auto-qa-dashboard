// Small JSON store for state that users change (QA mapping, Gmail token, email
// templates, send log, transcript-error overrides, custom segments, pipeline thresholds).
//
// Persistence options (in priority order):
//   1. DATA_DIR mounted persistent disk (Render Disks / local host)
//   2. Private GitHub Gist: STATE_GIST_ID + GITHUB_STATE_TOKEN (or GITHUB_TOKEN)
//   3. Upstash Redis REST: UPSTASH_REDIS_REST_URL + UPSTASH_REDIS_REST_TOKEN
//
// Reads remain synchronous via local cache files in DATA_DIR; when a remote backend is
// configured, init() hydrates local files at startup and writeJson()/remove() flush
// snapshots asynchronously in sequence so state survives Render free-tier restarts and is
// shared across all devices and users.
const fs = require("fs");
const path = require("path");

const DATA_DIR = process.env.DATA_DIR ? path.resolve(process.env.DATA_DIR) : __dirname;
const UPLOADS_DIR = path.join(DATA_DIR, "uploads");
fs.mkdirSync(UPLOADS_DIR, { recursive: true });

// Only user/config state files are synced remotely (never caches or temp uploads).
const REMOTE_FILES = new Set([
  "qa_recipients.json",
  "gmail_oauth_token.json",
  "review_email_template.json",
  "review_send_log.json",
  "vertical_report_config.json",
  "vertical_report_log.json",
  "overrides.json",
  "custom_segments.json",
  "pipeline_config.json",
  "sync_state.json"
]);

const GIST_FILENAME = "auto_qa_dashboard_state.json";

function remoteConfig() {
  const gistId = (process.env.STATE_GIST_ID || "").trim();
  const ghToken = (process.env.GITHUB_STATE_TOKEN || process.env.GITHUB_TOKEN || "").trim();
  if (gistId && ghToken) return { type: "github_gist", gistId, token: ghToken };

  const upUrl = (process.env.UPSTASH_REDIS_REST_URL || "").trim().replace(/\/+$/, "");
  const upToken = (process.env.UPSTASH_REDIS_REST_TOKEN || "").trim();
  if (upUrl && upToken) return { type: "upstash_redis", url: upUrl, token: upToken, key: (process.env.UPSTASH_STATE_KEY || "auto_qa_dashboard_state_v1").trim() };

  return null;
}

function persistenceMode() {
  const r = remoteConfig();
  if (r) return r.type;
  if (process.env.DATA_DIR) return "disk";
  return "temporary";
}

function isPersistent() {
  return persistenceMode() !== "temporary";
}

// Snapshot kept in memory when a remote backend is active
let remoteSnapshot = {};
// Until the remote copy has been read, pushing would overwrite it with only the files
// written since boot (wiping the QA mapping, Gmail token, logs...). So pushes wait for it.
let hydrated = false;
let hydrateRetry = null;
const writtenSinceBoot = new Set();
let flushChain = Promise.resolve();
let flushTimer = null;
let pendingFlush = false;

async function fetchRemoteSnapshot(cfg) {
  if (!cfg) return null;
  if (cfg.type === "github_gist") {
    const res = await fetch(`https://api.github.com/gists/${encodeURIComponent(cfg.gistId)}`, {
      headers: {
        Authorization: `Bearer ${cfg.token}`,
        Accept: "application/vnd.github+json",
        "User-Agent": "auto-qa-dashboard"
      },
      signal: AbortSignal.timeout(8000)
    });
    if (!res.ok) throw new Error(`GitHub Gist read failed (HTTP ${res.status})`);
    const body = await res.json();
    const file = body.files && body.files[GIST_FILENAME];
    if (!file || !file.content) return {};
    const parsed = JSON.parse(file.content);
    return parsed && typeof parsed === "object" ? parsed : {};
  }
  if (cfg.type === "upstash_redis") {
    const res = await fetch(`${cfg.url}/get/${encodeURIComponent(cfg.key)}`, {
      headers: { Authorization: `Bearer ${cfg.token}` },
      signal: AbortSignal.timeout(8000)
    });
    if (!res.ok) throw new Error(`Upstash Redis read failed (HTTP ${res.status})`);
    const body = await res.json();
    if (!body || !body.result) return {};
    let parsed = JSON.parse(body.result);
    if (typeof parsed === "string") parsed = JSON.parse(parsed); // values saved by the earlier double-encoding bug
    return parsed && typeof parsed === "object" ? parsed : {};
  }
  return null;
}

async function pushRemoteSnapshot(cfg, snapshot) {
  if (!cfg) return;
  const content = JSON.stringify(snapshot, null, 2);
  if (cfg.type === "github_gist") {
    const res = await fetch(`https://api.github.com/gists/${encodeURIComponent(cfg.gistId)}`, {
      method: "PATCH",
      headers: {
        Authorization: `Bearer ${cfg.token}`,
        Accept: "application/vnd.github+json",
        "Content-Type": "application/json",
        "User-Agent": "auto-qa-dashboard"
      },
      body: JSON.stringify({ files: { [GIST_FILENAME]: { content } } }),
      signal: AbortSignal.timeout(10000)
    });
    if (!res.ok) throw new Error(`GitHub Gist write failed (HTTP ${res.status})`);
    return;
  }
  if (cfg.type === "upstash_redis") {
    const res = await fetch(`${cfg.url}/set/${encodeURIComponent(cfg.key)}`, {
      method: "POST",
      headers: {
        Authorization: `Bearer ${cfg.token}`,
        "Content-Type": "application/json"
      },
      body: content, // Upstash stores the raw request body as the value
      signal: AbortSignal.timeout(10000)
    });
    if (!res.ok) throw new Error(`Upstash Redis write failed (HTTP ${res.status})`);
  }
}

function writeLocalAtomic(name, value) {
  const file = path.join(DATA_DIR, name);
  const tmp = `${file}.tmp-${process.pid}`;
  fs.writeFileSync(tmp, JSON.stringify(value, null, 2), "utf-8");
  fs.renameSync(tmp, file);
}

function scheduleRemoteFlush() {
  const cfg = remoteConfig();
  if (!cfg) return;
  pendingFlush = true;
  if (flushTimer) return;
  flushTimer = setTimeout(() => {
    flushTimer = null;
    void flush();
  }, 150);
  if (flushTimer.unref) flushTimer.unref();
}

function flush() {
  const cfg = remoteConfig();
  if (!cfg) return Promise.resolve();
  if (flushTimer) { clearTimeout(flushTimer); flushTimer = null; }
  if (!hydrated) { scheduleHydrateRetry(); return flushChain; } // pendingFlush stays set
  if (!pendingFlush) return flushChain;
  pendingFlush = false;
  const snap = JSON.parse(JSON.stringify(remoteSnapshot));
  flushChain = flushChain
    .then(() => pushRemoteSnapshot(cfg, snap))
    .catch(e => console.error(`[Store] Remote save error (${cfg.type}): ${e.message}`));
  return flushChain;
}

// Merge the remote copy under anything written locally since boot (local edits win).
function applyRemote(data) {
  let restored = 0;
  const merged = { ...data };
  for (const name of writtenSinceBoot) {
    if (Object.prototype.hasOwnProperty.call(remoteSnapshot, name)) merged[name] = remoteSnapshot[name];
    else delete merged[name]; // removed locally since boot
  }
  for (const [name, value] of Object.entries(merged)) {
    if (!REMOTE_FILES.has(name) || writtenSinceBoot.has(name)) continue;
    try { writeLocalAtomic(name, value); restored++; } catch (e) { console.error(`[Store] Could not hydrate ${name}: ${e.message}`); }
  }
  remoteSnapshot = merged;
  hydrated = true;
  return restored;
}

function scheduleHydrateRetry(delayMs = 30 * 1000) {
  if (hydrated || hydrateRetry) return;
  hydrateRetry = setTimeout(async () => {
    hydrateRetry = null;
    const cfg = remoteConfig();
    if (!cfg || hydrated) return;
    try {
      const data = await fetchRemoteSnapshot(cfg);
      const restored = applyRemote(data && typeof data === "object" ? data : {});
      console.log(`[Store] Remote state reachable again: restored ${restored} file(s) from ${cfg.type}.`);
      if (pendingFlush) flush();
    } catch (e) {
      console.error(`[Store] Remote state still unreachable (${cfg.type}): ${e.message}. Not saving remotely until it is.`);
      scheduleHydrateRetry(Math.min(delayMs * 2, 10 * 60 * 1000));
    }
  }, delayMs);
  if (hydrateRetry.unref) hydrateRetry.unref();
}

async function init() {
  const cfg = remoteConfig();
  if (!cfg) return { mode: persistenceMode(), restored: 0 };
  for (let attempt = 1; attempt <= 3; attempt++) {
    try {
      const data = await fetchRemoteSnapshot(cfg);
      const restored = applyRemote(data && typeof data === "object" ? data : {});
      console.log(`[Store] Hydrated ${restored} state file(s) from ${cfg.type}.`);
      return { mode: cfg.type, restored };
    } catch (e) {
      console.error(`[Store] Remote init attempt ${attempt} failed (${cfg.type}): ${e.message}`);
      if (attempt < 3) await new Promise(r => setTimeout(r, 1500 * attempt));
    }
  }
  console.error(`[Store] Starting without remote state; remote saves are paused until ${cfg.type} can be read.`);
  scheduleHydrateRetry();
  return { mode: cfg.type, restored: 0, degraded: true };
}

function readJson(name, fallback) {
  const file = path.join(DATA_DIR, name);
  try {
    if (fs.existsSync(file)) return JSON.parse(fs.readFileSync(file, "utf-8"));
  } catch (e) {
    console.error(`[Store] Could not read ${name}: ${e.message}`);
  }
  return fallback;
}

function writeJson(name, value) {
  try {
    writeLocalAtomic(name, value);
    if (REMOTE_FILES.has(name) && remoteConfig()) {
      remoteSnapshot[name] = value;
      writtenSinceBoot.add(name);
      scheduleRemoteFlush();
    }
    return true;
  } catch (e) {
    console.error(`[Store] Could not write ${name}: ${e.message}`);
    return false;
  }
}

function remove(name) {
  try { fs.unlinkSync(path.join(DATA_DIR, name)); } catch (e) { /* already gone */ }
  if (REMOTE_FILES.has(name) && remoteConfig()) {
    delete remoteSnapshot[name];
    writtenSinceBoot.add(name);
    scheduleRemoteFlush();
  }
}

module.exports = {
  DATA_DIR,
  UPLOADS_DIR,
  readJson,
  writeJson,
  remove,
  init,
  flush,
  persistenceMode,
  remoteReady: () => !remoteConfig() || hydrated,
  get PERSISTENT() { return isPersistent(); }
};
