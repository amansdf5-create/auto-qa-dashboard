const express = require("express");
const multer = require("multer");
const path = require("path");
const crypto = require("crypto");
const dataService = require("./dataService");
const PipelineService = require("./pipelineService");
const store = require("./store");

const app = express();
const PORT = process.env.PORT || 5000;
const ADMIN_TOKEN = process.env.ADMIN_TOKEN || "";
const AUTO_SYNC_MINUTES = Math.max(0, Number(process.env.AUTO_SYNC_MINUTES || 30));

app.disable("x-powered-by");
app.use(express.json({ limit: "100kb" }));
app.use((req, res, next) => {
  res.setHeader("X-Content-Type-Options", "nosniff");
  res.setHeader("X-Frame-Options", "DENY");
  res.setHeader("Referrer-Policy", "same-origin");
  next();
});

// ---------------------------------------------------------------------------
// Admin token: every request that changes data needs header x-admin-token.
// If ADMIN_TOKEN is not set, all write actions are disabled (read-only dashboard).
// ---------------------------------------------------------------------------
function safeEqual(a, b) {
  const x = Buffer.from(String(a));
  const y = Buffer.from(String(b));
  return x.length === y.length && crypto.timingSafeEqual(x, y);
}
function requireAdmin(req, res, next) {
  if (!ADMIN_TOKEN) return res.status(403).json({ error: "Write actions are disabled on this server (ADMIN_TOKEN is not set)." });
  if (!safeEqual(req.get("x-admin-token") || "", ADMIN_TOKEN)) return res.status(401).json({ error: "Admin token required" });
  next();
}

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
app.get("/api/health", (req, res) => {
  res.json({ status: "ok", time: new Date().toISOString(), segments: dataService.segments.size, persistentStorage: store.PERSISTENT, writesEnabled: Boolean(ADMIN_TOKEN) });
});
app.get("/api/live-sheet/status", wrap(() => dataService.getSyncStatus()));
app.get("/api/segments", wrap(() => dataService.getSegmentsList()));
app.get("/api/segment/:segmentId/full", wrap(req => dataService.getSegmentFullData(req.params.segmentId)));
app.get("/api/call/:segmentId/:callId", wrap(req => dataService.getCallDetails(req.params.segmentId, req.params.callId)));
app.get("/api/sheets", wrap(req => dataService.getAvailableSheets(String(req.query.file || ""))));

const pipelineService = new PipelineService(dataService);
app.get("/api/pipeline/config", wrap(() => ({ config: pipelineService.config })));
app.get("/api/pipeline/data", wrap(req => {
  const months = req.query.months ? { months_window: Math.min(12, Math.max(1, parseInt(req.query.months, 10) || 3)) } : {};
  return pipelineService.runPipeline(String(req.query.segment || "pc-male"), { config: months });
}));

// ---------------------------------------------------------------------------
// Write endpoints (admin token)
// ---------------------------------------------------------------------------
app.post("/api/auth/check", requireAdmin, (req, res) => res.json({ ok: true }));
app.post("/api/live-sheet/sync", requireAdmin, wrap(() => dataService.syncAllLiveSheets()));
app.post("/api/transcript-error/toggle", requireAdmin, wrap(req => {
  const { segmentId, callId, paramName = null, isError = null } = req.body || {};
  if (!segmentId || !callId) throw new Error("segmentId and callId are required");
  return dataService.toggleTranscriptError(String(segmentId), String(callId), paramName ? String(paramName) : null, isError);
}));
app.post("/api/sheets-from-url", requireAdmin, wrap(req => dataService.getSheetsFromUrl((req.body || {}).url)));
app.post("/api/segments/add", requireAdmin, wrap(req => dataService.addCustomSegment(req.body || {})));
app.post("/api/upload-excel", requireAdmin, (req, res) => {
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
app.post("/api/pipeline/config", requireAdmin, wrap(req => pipelineService.saveConfig(req.body)));
app.post("/api/pipeline/config/reset", requireAdmin, wrap(() => pipelineService.resetConfig()));

app.use("/api", (req, res) => res.status(404).json({ error: "Not found" }));

// ---------------------------------------------------------------------------
// Static client
// ---------------------------------------------------------------------------
const publicDir = path.join(__dirname, "..", "public");
app.use(express.static(publicDir, { maxAge: "5m" }));
app.use((req, res) => res.sendFile(path.join(publicDir, "index.html")));

// ---------------------------------------------------------------------------
// Background sync. On Render's free plan the server sleeps when idle and this timer
// stops; .github/workflows/sync.yml calls /api/live-sheet/sync on a schedule to wake it.
// ---------------------------------------------------------------------------
function startAutoSync() {
  if (!AUTO_SYNC_MINUTES) return;
  const run = async () => {
    try {
      const r = await dataService.syncAllLiveSheets();
      if (r.reason === "sync_in_progress") return;
      const failed = (r.syncedSheets || []).filter(s => s.status !== "ok");
      console.log(`[Auto-Sync] ${r.syncedSheets.length - failed.length}/${r.syncedSheets.length} sheets ok, ${r.changedFiles.length} changed${failed.length ? `; failed: ${failed.map(f => `${f.name} (${f.error})`).join(", ")}` : ""}`);
    } catch (e) {
      console.error("[Auto-Sync] Unexpected error:", e.message);
    }
  };
  setTimeout(run, 20 * 1000).unref(); // first sync shortly after boot (Render wakes from sleep stale)
  setInterval(run, AUTO_SYNC_MINUTES * 60 * 1000).unref();
}

process.on("unhandledRejection", e => console.error("[Process] Unhandled rejection:", e && e.message ? e.message : e));

if (require.main === module) {
  app.listen(PORT, "0.0.0.0", () => {
    console.log(`Auto QA dashboard on http://0.0.0.0:${PORT} (writes ${ADMIN_TOKEN ? "enabled" : "disabled"}, storage ${store.PERSISTENT ? "persistent" : "temporary"})`);
    startAutoSync();
  });
}

module.exports = app;
