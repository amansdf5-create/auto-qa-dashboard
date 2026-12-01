// Measures response times of every dashboard API.
//   BASE_URL=https://auto-qa-dashboard.onrender.com PASSWORD=... DUMP=path/to/export.csv node scripts/bench-api.js
// Defaults: BASE_URL=http://localhost:5000, RUNS=15. Prints p50 / p95 / min / max in ms and the
// server-side Server-Timing for the dump endpoints. Use the viewer password; nothing is changed
// except a temporary dump analysis that is deleted at the end.
const fs = require("fs");
const BASE = (process.env.BASE_URL || "http://localhost:5000").replace(/\/$/, "");
const RUNS = Number(process.env.RUNS || 15);
const PASSWORD = process.env.PASSWORD || "";
const DUMP = process.env.DUMP || "";
let cookie = "";

const now = () => Number(process.hrtime.bigint()) / 1e6;
async function req(method, path, { body, headers = {} } = {}) {
  const t0 = now();
  const res = await fetch(BASE + path, { method, headers: { Origin: BASE, ...(cookie ? { Cookie: cookie } : {}), ...headers }, body });
  const buf = Buffer.from(await res.arrayBuffer());
  return { ms: now() - t0, status: res.status, bytes: buf.length, body: buf, headers: res.headers };
}
const stats = arr => {
  const s = [...arr].sort((a, b) => a - b);
  const q = p => s[Math.min(s.length - 1, Math.floor(p * s.length))];
  return { runs: s.length, p50: +q(0.5).toFixed(1), p95: +q(0.95).toFixed(1), min: +s[0].toFixed(1), max: +s[s.length - 1].toFixed(1) };
};
async function measure(label, fn, runs = RUNS) {
  const times = [], extra = {};
  for (let i = 0; i < runs; i++) {
    const r = await fn();
    if (r.status >= 400) throw new Error(`${label}: HTTP ${r.status} ${r.body.toString().slice(0, 200)}`);
    times.push(r.ms);
    extra.kb = +(r.bytes / 1024).toFixed(1);
    const st = r.headers.get("server-timing");
    if (st) extra.serverTiming = st;
  }
  return { endpoint: label, ...stats(times), ...extra };
}

(async () => {
  const rows = [];
  const cold = await req("GET", "/api/health");
  rows.push({ endpoint: "GET /api/health (first call, includes Render wake-up if asleep)", runs: 1, p50: +cold.ms.toFixed(1) });
  rows.push(await measure("GET /api/health", () => req("GET", "/api/health")));
  rows.push(await measure("GET / (page)", () => req("GET", "/")));
  rows.push(await measure("GET /app.js", () => req("GET", "/app.js")));

  if (!PASSWORD) { console.table(rows); console.log("Set PASSWORD to measure the logged-in APIs."); return; }
  const login = await req("POST", "/api/auth/login", { body: JSON.stringify({ password: PASSWORD }), headers: { "Content-Type": "application/json" } });
  if (login.status !== 200) throw new Error(`Login failed: HTTP ${login.status}`);
  rows.push({ endpoint: "POST /api/auth/login", runs: 1, p50: +login.ms.toFixed(1) });
  cookie = (login.headers.get("set-cookie") || "").split(";")[0];

  const segs = JSON.parse((await req("GET", "/api/segments")).body);
  const seg = (segs.find(s => s.id === "pc-male") || segs[0]).id;
  rows.push(await measure("GET /api/auth/me", () => req("GET", "/api/auth/me")));
  rows.push(await measure("GET /api/segments", () => req("GET", "/api/segments")));
  rows.push(await measure(`GET /api/segment/${seg}/full`, () => req("GET", `/api/segment/${seg}/full`)));
  rows.push(await measure("GET /api/live-sheet/status", () => req("GET", "/api/live-sheet/status")));
  rows.push(await measure("GET /api/pipeline/config", () => req("GET", "/api/pipeline/config")));
  rows.push(await measure(`GET /api/pipeline/data?segment=${seg}`, () => req("GET", `/api/pipeline/data?segment=${seg}`)));
  const full = JSON.parse((await req("GET", `/api/segment/${seg}/full`)).body);
  const callId = full.calls[0][0];
  rows.push(await measure("GET /api/call/:segment/:callId", () => req("GET", `/api/call/${seg}/${encodeURIComponent(callId)}`)));

  if (DUMP && fs.existsSync(DUMP)) {
    const file = fs.readFileSync(DUMP);
    const name = require("path").basename(DUMP);
    let id = null;
    rows.push(await measure(`POST /api/dump/upload (${(file.length / 1048576).toFixed(1)} MB)`, async () => {
      const r = await req("POST", `/api/dump/upload?name=${encodeURIComponent(name)}`, { body: file, headers: { "Content-Type": "application/octet-stream" } });
      if (r.status === 200) id = JSON.parse(r.body).id;
      return r;
    }, Math.min(RUNS, 5)));
    rows.push(await measure("GET /api/dump/:id/summary", () => req("GET", `/api/dump/${id}/summary`)));
    rows.push(await measure("GET /api/dump/:id/summary?groupBy=agent", () => req("GET", `/api/dump/${id}/summary?groupBy=agent`)));
    rows.push(await measure("GET /api/dump/:id/summary?groupBy=week&from&to", () => req("GET", `/api/dump/${id}/summary?groupBy=week&from=2026-11-08&to=2026-11-21`)));
    rows.push(await measure("GET /api/dump/:id/export.csv", () => req("GET", `/api/dump/${id}/export.csv`)));
    const del = await req("DELETE", `/api/dump/${id}`);
    rows.push({ endpoint: "DELETE /api/dump/:id", runs: 1, p50: +del.ms.toFixed(1) });
  }
  if (process.argv.includes("--json")) console.log(JSON.stringify(rows, null, 1));
  else console.table(rows);
})().catch(e => { console.error(e.message); process.exit(1); });
