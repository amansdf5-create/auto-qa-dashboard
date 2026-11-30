const express = require("express");
const cors = require("cors");
const multer = require("multer");
const path = require("path");
const fs = require("fs");
const dataService = require("./dataService");

const app = express();
const PORT = process.env.PORT || 5000;

app.use(cors());
app.use(express.json());

// Setup multer for uploading new segment Excel files
const uploadDir = path.join(__dirname, "uploads");
if (!fs.existsSync(uploadDir)) {
  fs.mkdirSync(uploadDir, { recursive: true });
}

const storage = multer.diskStorage({
  destination: (req, file, cb) => cb(null, uploadDir),
  filename: (req, file, cb) => {
    const unique = `${Date.now()}-${file.originalname}`;
    cb(null, unique);
  }
});
const upload = multer({ storage });

// Health check
app.get("/api/health", (req, res) => {
  res.json({ status: "ok", timestamp: new Date().toISOString() });
});

// Live Sheet Status
app.get("/api/live-sheet/status", (req, res) => {
  try {
    const config = dataService.liveConfig || {};
    res.json({
      connected: true,
      url: config.url || null,
      lastSyncedAt: config.lastSyncedAt || new Date().toISOString(),
      autoSyncMinutes: config.autoSyncMinutes || 5,
      sheets: [
        { 
          id: "o1_to_o4", 
          name: "CRM Audit Sheet (O1 to O4)", 
          url: "https://docs.google.com/spreadsheets/d/1SV_YMG6wYsp8IvZ66rTjJMtcsbjEYHg4r2L83LAq7aQ", 
          status: "Live Synced",
          segments: ["O1 Male", "O1 Female", "O2 Male", "O2 Female", "O3 Male", "O3 Female", "O4 Male", "O4 Female"]
        },
        { 
          id: "o5", 
          name: "CRM Audit Sheet (O5)", 
          url: "https://docs.google.com/spreadsheets/d/17pUelHxCzOBArAhB9WcOkqJPLXy-Z8ouzHYdcDxMyp4", 
          status: "Live Synced",
          segments: ["O5 Male", "O5 Female"]
        },
        { 
          id: "pc_male", 
          name: "PC Male Audit Sheet", 
          url: "https://docs.google.com/spreadsheets/d/1tk_9ZS76bcVLxjEhOPbDxdP1pydDL-GhAYG2WG2Y9Ws", 
          status: "Live Synced",
          segments: ["PC Male"]
        },
        { 
          id: "pc_female", 
          name: "PC Female Audit Sheet", 
          url: "https://docs.google.com/spreadsheets/d/13tlfM9yh4ICnHNEcz3ZBwsxU7rOrVloQdpsq_GlaFIU", 
          status: "Live Synced",
          segments: ["PC Female"]
        },
        { 
          id: "presales", 
          name: "Presales Audit Sheet", 
          url: "https://docs.google.com/spreadsheets/d/1Djk5-jEOI95zB6sZdgMZZB4-69YYEktcHqeRzWfuJ0A", 
          status: "Live Synced",
          segments: ["Presales Male", "Presales Male (Oct)"]
        }
      ]
    });
  } catch (e) {
    res.status(500).json({ error: e.message });
  }
});

// Update Live Google Sheet URLs
app.post("/api/live-sheet/update-sheets", async (req, res) => {
  try {
    const { sheets, autoSyncMinutes } = req.body;
    if (autoSyncMinutes) {
      dataService.liveConfig.autoSyncMinutes = parseInt(autoSyncMinutes, 10);
    }
    const result = await dataService.syncAllLiveSheets();
    res.json(result);
  } catch (e) {
    res.status(500).json({ error: e.message });
  }
});

// Connect to Live Google Sheet
app.post("/api/live-sheet/connect", async (req, res) => {
  try {
    const { url, autoSyncMinutes } = req.body;
    if (autoSyncMinutes) {
      dataService.liveConfig.autoSyncMinutes = parseInt(autoSyncMinutes, 10);
    }
    const result = url 
      ? await dataService.syncFromLiveGoogleSheet(url)
      : await dataService.syncAllLiveSheets();
    res.json(result);
  } catch (e) {
    res.status(400).json({ error: e.message });
  }
});

// Manual Sync Now
app.post("/api/live-sheet/sync", async (req, res) => {
  try {
    const result = await dataService.syncAllLiveSheets();
    res.json(result);
  } catch (e) {
    res.status(500).json({ error: e.message });
  }
});

// List all segments
app.get("/api/segments", (req, res) => {
  try {
    const list = dataService.getSegmentsList();
    res.json(list);
  } catch (e) {
    res.status(500).json({ error: e.message });
  }
});

// Get available sheets from workbook
app.get("/api/sheets", (req, res) => {
  try {
    const filePath = req.query.filePath;
    const sheets = dataService.getAvailableSheets(filePath);
    res.json(sheets);
  } catch (e) {
    res.status(500).json({ error: e.message });
  }
});

// Query data for a segment with filters
app.get("/api/data", (req, res) => {
  try {
    const segmentId = req.query.segment || "o1-male";
    const data = dataService.querySegment(segmentId, req.query);
    res.json(data);
  } catch (e) {
    res.status(400).json({ error: e.message });
  }
});

// Ultra-fast full segment raw data for instant client-side computation
app.get("/api/segment/:segmentId/full", (req, res) => {
  try {
    const { segmentId } = req.params;
    const fullData = dataService.getSegmentFullData(segmentId);
    res.json(fullData);
  } catch (e) {
    res.status(404).json({ error: e.message });
  }
});

// Get single call audit details
app.get("/api/call/:segmentId/:callId", (req, res) => {
  try {
    const { segmentId, callId } = req.params;
    const details = dataService.getCallDetails(segmentId, callId);
    res.json(details);
  } catch (e) {
    res.status(404).json({ error: e.message });
  }
});

// Toggle transcript error for call or parameter
app.post("/api/transcript-error/toggle", (req, res) => {
  try {
    const { segmentId, callId, paramName, isError } = req.body;
    if (!segmentId || !callId) {
      return res.status(400).json({ error: "segmentId and callId required" });
    }
    const result = dataService.toggleTranscriptError(segmentId, callId, paramName, isError);
    res.json(result);
  } catch (e) {
    res.status(400).json({ error: e.message });
  }
});

// Inspect Google Sheet URL and get available tabs
app.post("/api/sheets-from-url", async (req, res) => {
  try {
    const { url } = req.body;
    if (!url) return res.status(400).json({ error: "Google Sheet URL required" });
    const result = await dataService.getSheetsFromUrl(url);
    res.json(result);
  } catch (e) {
    res.status(400).json({ error: e.message });
  }
});

// Add new segment
app.post("/api/segments/add", (req, res) => {
  try {
    const { id, name, sheetName, filePath, sheetUrl, category, gender } = req.body;
    const result = dataService.addCustomSegment({ id, name, sheetName, filePath, sheetUrl, category, gender });
    res.json(result);
  } catch (e) {
    res.status(400).json({ error: e.message });
  }
});

// Upload new Excel file
app.post("/api/upload-excel", upload.single("file"), (req, res) => {
  try {
    if (!req.file) {
      return res.status(400).json({ error: "No file uploaded" });
    }
    const filePath = req.file.path;
    const sheets = dataService.getAvailableSheets(filePath);
    res.json({
      success: true,
      filename: req.file.originalname,
      filePath,
      sheets
    });
  } catch (e) {
    res.status(500).json({ error: e.message });
  }
});

// --- Accuracy Pipeline (Weekly & Monthly Analysis) Routes ---
const PipelineService = require("./pipelineService");
const pipelineService = new PipelineService(dataService);

app.get("/api/pipeline/config", (req, res) => {
  res.json({
    config: pipelineService.config
  });
});

app.post("/api/pipeline/config", (req, res) => {
  try {
    const result = pipelineService.saveConfig(req.body);
    res.json(result);
  } catch (e) {
    res.status(400).json({ error: e.message });
  }
});

app.post("/api/pipeline/config/reset", (req, res) => {
  try {
    const result = pipelineService.resetConfig();
    res.json(result);
  } catch (e) {
    res.status(500).json({ error: e.message });
  }
});

app.get("/api/pipeline/data", (req, res) => {
  try {
    const { segment = "pc-male" } = req.query;
    const result = pipelineService.runPipeline(segment);
    res.json(result);
  } catch (e) {
    res.status(500).json({ error: e.message });
  }
});

// Serve public static files
const publicDir = path.join(__dirname, "../public");
if (!fs.existsSync(publicDir)) {
  fs.mkdirSync(publicDir, { recursive: true });
}
app.use(express.static(publicDir));
app.use((req, res, next) => {
  if (req.method === "GET" && !req.path.startsWith("/api")) {
    return res.sendFile(path.join(publicDir, "index.html"));
  }
  next();
});

if (require.main === module) {
  app.listen(PORT, "0.0.0.0", () => {
    console.log(`CRM Audit API server running on http://0.0.0.0:${PORT}`);
  });
}

// Background Auto-sync timer every 5 minutes across all live Google Sheets
setInterval(async () => {
  try {
    console.log(`[Auto-Sync] Auto-fetching latest live Google Sheet data across all sheets...`);
    await dataService.syncAllLiveSheets();
    console.log(`[Auto-Sync] All live Google Sheets updated successfully at ${new Date().toISOString()}`);
  } catch (e) {
    console.error(`[Auto-Sync] Error syncing live sheets:`, e.message);
  }
}, 5 * 60 * 1000); // Check every 5 minutes

// Initial live background sync 30 seconds after server start
setTimeout(async () => {
  try {
    console.log(`[Auto-Sync] Running initial live sync across all Google Sheets...`);
    await dataService.syncAllLiveSheets();
    console.log(`[Auto-Sync] Initial live sync completed.`);
  } catch (e) {
    console.warn(`[Auto-Sync] Initial live sync notice:`, e.message);
  }
}, 30000);

module.exports = app;
