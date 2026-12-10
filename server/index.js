const express = require("express");
const multer = require("multer");
const path = require("path");
const crypto = require("crypto");
const dataService = require("./dataService");
const PipelineService = require("./pipelineService");
const store = require("./store");
const auth = require("./auth");
const { jsonGzip, staticGzip } = require("./compress");

const app = express();
const PORT = process.env.PORT || 5000;
const IS_PROD = process.env.NODE_ENV === "production";
const AUTO_SYNC_MINUTES = Math.max(0, Number(process.env.AUTO_SYNC_MINUTES || 30));

app.disable("x-powered-by");
app.use(express.json({ limit: "100kb" }));
app.use("/api", jsonGzip);
// Content Security Policy: scripts only from this site and the 3 pinned libraries, data only
// from this site (connect-src 'self'), so an injected script could not send data elsewhere.
// 'unsafe-inline' is needed for the page's inline onclick handlers; 'unsafe-eval' for the Tailwind CDN.
const CSP = [
  "default-src 'self'",
  "script-src 'self' 'unsafe-inline' 'unsafe-eval' https://cdn.tailwindcss.com https://unpkg.com https://cdn.jsdelivr.net",
  "style-src 'self' 'unsafe-inline' https://fonts.googleapis.com",
  "font-src 'self' https://fonts.gstatic.com",
  "img-src 'self' data:",
  "connect-src 'self'",
  "form-action 'self'",
  "base-uri 'none'",
  "object-src 'none'",
  "frame-ancestors 'none'"
].join("; ");

app.use((req, res, next) => {
  res.setHeader("X-Content-Type-Options", "nosniff");
  res.setHeader("X-Frame-Options", "DENY");
  res.setHeader("Referrer-Policy", "no-referrer");
  res.setHeader("Content-Security-Policy", CSP);
  res.setHeader("Cross-Origin-Opener-Policy", "same-origin");
  res.setHeader("Permissions-Policy", "camera=(), microphone=(), geolocation=()");
  if (IS_PROD) res.setHeader("Strict-Transport-Security", "max-age=31536000; includeSubDomains");
  // Audit data must never be stored by the browser or any proxy cache
  if (req.path.startsWith("/api/")) res.setHeader("Cache-Control", "no-store");
  next();
});

// Wraps handlers so thrown errors become JSON responses instead of crashes
const wrap = fn => async (req, res) => {
  try {
    res.json(await fn(req, res));
  } catch (e) {
    const status = e.status || (e.code === "LIMIT_FILE_SIZE" ? 413 : 400);
    if (status >= 500) console.error(e);
    res.status(status).json({ error: e.message });
  }
};

// ---------------------------------------------------------------------------
// Uploads: random server-side file name, Excel or CSV only, 25 MB cap
// ---------------------------------------------------------------------------
const upload = multer({
  storage: multer.diskStorage({
    destination: (req, file, cb) => cb(null, store.UPLOADS_DIR),
    filename: (req, file, cb) => {
      const ext = path.extname(file.originalname || "").toLowerCase();
      cb(null, `upload_${Date.now()}_${crypto.randomBytes(4).toString("hex")}${ext}`);
    }
  }),
  limits: { fileSize: 25 * 1024 * 1024, files: 1 },
  fileFilter: (req, file, cb) => {
    const ok = [".xlsx", ".xls", ".csv"].includes(path.extname(file.originalname || "").toLowerCase());
    cb(ok ? null : Object.assign(new Error("Only .xlsx, .xls or .csv files are allowed"), { status: 400 }), ok);
  }
});

// ---------------------------------------------------------------------------
// Read endpoints
// ---------------------------------------------------------------------------
// Public: only a liveness check, with no details
app.get("/api/health", (req, res) => res.json({ status: "ok" }));

// Login (same-origin only, rate limited inside auth.login)
app.post("/api/auth/login", (req, res) => {
  if (!auth._internals.sameOrigin(req)) return res.status(403).json({ error: "Request must come from the dashboard page" });
  auth.login(req, res);
});
app.post("/api/auth/logout", auth.logout);
app.get("/api/auth/me", auth.me);

// Everything below needs a logged-in session
// Raw Google Sheet links are shown to admins only
const isAdmin = req => req.session && req.session.r === "admin";
app.get("/api/live-sheet/status", auth.requireViewer, wrap(req => {
  const st = dataService.getSyncStatus();
  if (!isAdmin(req)) st.sheets = st.sheets.map(({ url, ...rest }) => rest);
  return st;
}));
app.get("/api/segments", auth.requireViewer, wrap(req => {
  const list = dataService.getSegmentsList();
  return isAdmin(req) ? list : list.map(({ sheetUrl, ...rest }) => rest);
}));
// The full segment payload is the largest response (about 1.7 MB of JSON for PC Male); keep it
// serialised and gzipped until the data changes instead of rebuilding it on every load
const fullCache = new Map();
app.get("/api/segment/:segmentId/full", auth.requireViewer, (req, res) => {
  try {
    const id = req.params.segmentId;
    const key = `${id}|${dataService.dataVersion}`;
    let hit = fullCache.get(key);
    if (!hit) {
      const text = JSON.stringify(dataService.getSegmentFullData(id));
      hit = { text, gz: require("zlib").gzipSync(text, { level: 6 }) };
      for (const k of fullCache.keys()) if (k.startsWith(`${id}|`)) fullCache.delete(k);
      fullCache.set(key, hit);
    }
    res.setHeader("Content-Type", "application/json; charset=utf-8");
    res.setHeader("Vary", "Accept-Encoding");
    if (/\bgzip\b/.test(String(req.headers["accept-encoding"] || ""))) {
      res.setHeader("Content-Encoding", "gzip");
      res.end(hit.gz);
    } else {
      res.end(hit.text);
    }
  } catch (e) {
    res.status(e.status || 400).json({ error: e.message });
  }
});
app.get("/api/call/:segmentId/:callId", auth.requireAdmin, wrap(req => dataService.getCallDetails(req.params.segmentId, req.params.callId)));
app.get("/api/sheets", auth.requireAdmin, wrap(req => dataService.getAvailableSheets(String(req.query.file || ""))));
app.get("/api/sheet-links", auth.requireAdmin, wrap(() => dataService.getSyncStatus().sheets.map(s => ({ name: s.name, url: s.url }))));

const pipelineService = new PipelineService(dataService);
app.get("/api/pipeline/config", auth.requireAdmin, wrap(() => ({ config: pipelineService.config })));
app.get("/api/pipeline/data", auth.requireAdmin, wrap(req => {
  const months = req.query.months ? { months_window: Math.min(12, Math.max(1, parseInt(req.query.months, 10) || 3)) } : {};
  return pipelineService.runPipeline(String(req.query.segment || "pc-male"), { config: months });
}));

// ---------------------------------------------------------------------------
// Write endpoints (admin token, except Refresh Data which allows viewer too)
// ---------------------------------------------------------------------------
app.post("/api/live-sheet/sync", auth.requireRefreshAccess, wrap(async req => {
  const mode = String(req.query.mode || "").trim();
  const sheet = req.query.sheet ? String(req.query.sheet).trim() : null;
  const runSync = () => (sheet || mode === "next") ? dataService.syncNextSheet(sheet || "next") : dataService.syncAllLiveSheets();
  if (req.query.async === "1") {
    const already = Boolean(dataService.syncing);
    if (!already) {
      runSync().catch(e => console.error("[AsyncSync]", e && e.message ? e.message : e));
    }
    const st = dataService.getSyncStatus();
    return { started: !already, syncing: true, reason: already ? "sync_in_progress" : null, progress: st.progress };
  }
  const r = await runSync();
  // The scheduled job (or viewer refresh) only needs a summary without raw sheet details
  if (!req.session || !isAdmin(req)) return { success: r.success, partial: r.partial, reason: r.reason, sheetsOk: (r.syncedSheets || []).filter(s => s.status === "ok").length, sheetsTotal: (r.syncedSheets || []).length };
  return r;
}));
app.post("/api/transcript-error/toggle", auth.requireAdmin, wrap(req => {
  const { segmentId, callId, paramName = null, isError = null } = req.body || {};
  if (!segmentId || !callId) throw new Error("segmentId and callId are required");
  return dataService.toggleTranscriptError(String(segmentId), String(callId), paramName ? String(paramName) : null, isError);
}));
app.post("/api/sheets-from-url", auth.requireAdmin, wrap(req => dataService.getSheetsFromUrl((req.body || {}).url)));
app.post("/api/segments/add", auth.requireAdmin, wrap(req => dataService.addCustomSegment(req.body || {})));
app.post("/api/upload-excel", auth.requireAdmin, (req, res) => {
  upload.single("file")(req, res, err => {
    if (err) return res.status(err.status || (err.code === "LIMIT_FILE_SIZE" ? 413 : 400)).json({ error: err.message });
    if (!req.file) return res.status(400).json({ error: "No file uploaded" });
    try {
      res.json({ success: true, filename: req.file.originalname, fileName: req.file.filename, sheets: dataService.getAvailableSheets(req.file.filename) });
    } catch (e) {
      res.status(400).json({ error: `Could not read the workbook: ${e.message}` });
    }
  });
});
app.post("/api/pipeline/config", auth.requireAdmin, wrap(req => pipelineService.saveConfig(req.body)));
app.post("/api/pipeline/config/reset", auth.requireAdmin, wrap(() => pipelineService.resetConfig()));

// Dump analyser (admin only): upload an Auto QA or audit dump and get Pass / Fail / NA counts per parameter
const { createDumpRouter, createReviewRouter } = require("./dump/routes");
app.use("/api/dump", createDumpRouter({ requireViewer: auth.requireAdmin, requireAdmin: auth.requireAdmin }));
// Daily fail review emails (admin): QA list, send, log
app.use("/api/review", createReviewRouter({ requireAdmin: auth.requireAdmin }));
// Daily Vertical Accuracy report (manual + 8 PM IST scheduled)
const verticalReport = require("./verticalReport");
app.use("/api/vertical-report", verticalReport.createVerticalReportRouter({ dataService, requireAdmin: auth.requireAdmin, requireSyncAccess: auth.requireSyncAccess }));

app.use("/api", (req, res) => res.status(404).json({ error: "Not found" }));

// ---------------------------------------------------------------------------
// Static client
// ---------------------------------------------------------------------------
const publicDir = path.join(__dirname, "..", "public");
const MOBILE_CSP = CSP.replace(" 'unsafe-eval'", "");
// Mobile app screens (opened by the Android app; also usable in a phone browser)
app.get("/m", (req, res) => {
  res.setHeader("Content-Security-Policy", MOBILE_CSP);
  res.sendFile("m.html", { root: publicDir });
});
app.use(staticGzip(publicDir));
app.use(express.static(publicDir, { maxAge: "5m" }));
app.use((req, res) => res.sendFile("index.html", { root: publicDir }));

// ---------------------------------------------------------------------------
// Background sync. On Render's free plan the server sleeps when idle and this timer
// stops; .github/workflows/sync.yml calls /api/live-sheet/sync on a schedule to wake it.
// ---------------------------------------------------------------------------
function startAutoSync() {
  if (!AUTO_SYNC_MINUTES) return;
  const cycleMs = AUTO_SYNC_MINUTES * 60 * 1000;
  // Catch up on any stale/unsynced sheets sequentially shortly after boot (low peak RAM)
  const catchUp = async () => {
    try {
      const r = await dataService.syncStaleSheets(Math.min(cycleMs, 20 * 60 * 1000));
      if (r.skipped || r.reason === "sync_in_progress") return;
      const failed = (r.syncedSheets || []).filter(s => s.status !== "ok");
      console.log(`[Auto-Sync Boot] ${r.syncedSheets.length - failed.length}/${r.syncedSheets.length} sheets ok, ${r.changedFiles.length} changed`);
    } catch (e) {
      console.error("[Auto-Sync Boot] Unexpected error:", e.message);
    }
  };
  // Staggered background rotation: 1 sheet per tick so Google Sheets & RAM load stays flat
  const tickMs = Math.max(2 * 60 * 1000, Math.round(cycleMs / Math.max(1, dataService.liveSheetList().length)));
  const rotate = async () => {
    try {
      const r = await dataService.syncNextSheet();
      if (r.reason === "sync_in_progress") return;
      const s = (r.syncedSheets || [])[0];
      if (s && (s.changed || s.status !== "ok")) {
        console.log(`[Auto-Sync Stagger] ${s.name}: ${s.status}${s.changed ? " (updated)" : ""}${s.error ? ` (${s.error})` : ""}`);
      }
    } catch (e) {
      console.error("[Auto-Sync Stagger] Unexpected error:", e.message);
    }
  };
  setTimeout(catchUp, 15 * 1000).unref();
  setInterval(rotate, tickMs).unref();

}

// Backup for the 8 PM IST report when the server is awake; runs even if auto sync is off
function startVerticalSchedule() {
  const checkVerticalSchedule = async () => {
    try {
      const cfg = verticalReport.getConfig();
      if (!cfg.schedule || !cfg.schedule.enabled) return;
      const now = verticalReport.istNowParts();
      const nowMins = now.hour * 60 + now.minute;
      const targetMins = cfg.schedule.hourIst * 60 + cfg.schedule.minuteIst;
      if (nowMins < targetMins || nowMins > targetMins + 30) return;
      if (verticalReport.alreadySentAutomated(now.date)) return;
      const r = await verticalReport.runScheduledReport({ dataService, syncBeforeSend: true });
      if (!r.skipped) console.log(`[VerticalReport] Automated 8 PM IST email sent (${r.totalCalls} audits).`);
    } catch (e) {
      console.error("[VerticalReport] Scheduled run error:", e.message);
    }
  };
  setInterval(checkVerticalSchedule, 60 * 1000).unref();
}

function startCleanup() {
  const run = () => { try { dataService.cleanupTempFiles(); } catch (e) { console.error("[Cleanup]", e.message); } };
  setTimeout(run, 60 * 1000).unref();
  setInterval(run, 6 * 3600 * 1000).unref();
}

process.on("unhandledRejection", e => console.error("[Process] Unhandled rejection:", e && e.message ? e.message : e));

if (require.main === module) {
  (async () => {
    await store.init();
    dataService.reloadStoreState();
    pipelineService.reloadConfig();
    app.listen(PORT, "0.0.0.0", () => {
      console.log(`Auto QA dashboard on http://0.0.0.0:${PORT} (storage: ${store.persistenceMode()})`);
      startAutoSync();
      startVerticalSchedule();
      startCleanup();
    });
  })().catch(e => {
    console.error("[Boot] Fatal startup error:", e);
    process.exit(1);
  });
}

module.exports = app;
