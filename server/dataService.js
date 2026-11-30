const XLSX = require("xlsx");
const path = require("path");
const fs = require("fs");
const zlib = require("zlib");

const PROJECT_WORKBOOK_PATH = path.join(__dirname, "..", "downloads", "crm_audit_o1_to_o4.xlsx");
const LOCAL_FALLBACK_PATH = "C:/Users/Admin/Downloads/CRM audit sheet - O1 to O4 (1).xlsx";
const DEFAULT_FILE_PATH = fs.existsSync(PROJECT_WORKBOOK_PATH) ? PROJECT_WORKBOOK_PATH : LOCAL_FALLBACK_PATH;
const LIVE_SHEET_DOWNLOAD_PATH = path.join(__dirname, "live_sheet_cache.xlsx");
const OVERRIDES_FILE = path.join(__dirname, "overrides.json");
const SEGMENTS_FILE = path.join(__dirname, "custom_segments.json");
const LIVE_CONFIG_FILE = path.join(__dirname, "live_sheet_config.json");

const O5_FILE_PATH = path.join(__dirname, "..", "downloads", "O5.xlsx");
const PC_MALE_FILE_PATH = path.join(__dirname, "..", "downloads", "PC_Male.xlsx");
const PC_FEMALE_FILE_PATH = path.join(__dirname, "..", "downloads", "PC_Female.xlsx");
const PRESALES_FILE_PATH = path.join(__dirname, "..", "downloads", "Presales.xlsx");
const PARSED_CACHE_FILE = path.join(__dirname, "..", "downloads", "parsed_segments_cache.json");
const COMPACT_CACHE_FILE = path.join(__dirname, "compact_cache.json.gz");

// Helper to convert Excel serial dates, JS Date objects, or text to ISO strings YYYY-MM-DD
function normalizeDate(rawDate) {
  if (rawDate === undefined || rawDate === null || rawDate === "") return null;
  
  // If already a JS Date object
  if (rawDate instanceof Date || (typeof rawDate === "object" && typeof rawDate.getFullYear === "function")) {
    // Add 12 hours (43,200,000 ms) to avoid timezone offset (e.g. 18:29:50 UTC) dropping into the previous day
    const adjusted = new Date(rawDate.getTime() + 12 * 3600 * 1000);
    const yyyy = adjusted.getUTCFullYear();
    const mm = String(adjusted.getUTCMonth() + 1).padStart(2, "0");
    const dd = String(adjusted.getUTCDate()).padStart(2, "0");
    return `${yyyy}-${mm}-${dd}`;
  }

  // If number or numeric string (Excel serial date)
  if (typeof rawDate === "number" || (!isNaN(rawDate) && !isNaN(parseFloat(rawDate)))) {
    const num = parseFloat(rawDate);
    if (num > 30000 && num < 60000) {
      try {
        return XLSX.SSF.format("yyyy-mm-dd", num);
      } catch (e) {
        const date = new Date((num - 25569) * 86400 * 1000 + 12 * 3600 * 1000);
        const yyyy = date.getUTCFullYear();
        const mm = String(date.getUTCMonth() + 1).padStart(2, "0");
        const dd = String(date.getUTCDate()).padStart(2, "0");
        return `${yyyy}-${mm}-${dd}`;
      }
    }
  }

  let str = String(rawDate).trim().replace(/^[^0-9a-zA-Z]+/, "");
  // Strip accidental leading prefixes like "v" before date e.g. "v21/11/2026"
  str = str.replace(/^[a-zA-Z\s]+(?=\d{1,2}[\/\-\.])/, "");
  
  // Try parsing native date string like "Fri Aug 28 2026..."
  const parsedNative = Date.parse(str);
  if (!isNaN(parsedNative) && str.length > 15) {
    const d = new Date(parsedNative);
    const yyyy = d.getFullYear();
    const mm = String(d.getMonth() + 1).padStart(2, "0");
    const dd = String(d.getDate()).padStart(2, "0");
    return `${yyyy}-${mm}-${dd}`;
  }

  const lowerStr = str.toLowerCase();
  
  // Format like "27/08/26" or "27-08-2026" or "21/11/2026"
  const dmyMatch = lowerStr.match(/^(\d{1,2})[\/\-\.](\d{1,2})[\/\-\.](\d{2,4})$/);
  if (dmyMatch) {
    let year = parseInt(dmyMatch[3], 10);
    if (year < 100) year += 2000;
    const month = String(dmyMatch[2]).padStart(2, "0");
    const day = String(dmyMatch[1]).padStart(2, "0");
    return `${year}-${month}-${day}`;
  }

  // Format like "27th aug", "03rd sep", "26 sept", "31st aug 2026", "8th july"
  const textMatch = lowerStr.match(/^(\d{1,2})(?:st|nd|rd|th)?\s+([a-z]+)(?:\s+(\d{4}))?$/);
  if (textMatch) {
    const day = String(textMatch[1]).padStart(2, "0");
    const monthStr = textMatch[2].substring(0, 3);
    const months = { jan: "01", feb: "02", mar: "03", apr: "04", may: "05", jun: "06", jul: "07", aug: "08", sep: "09", oct: "10", nov: "11", dec: "12" };
    const month = months[monthStr] || "09";
    const year = textMatch[3] ? textMatch[3] : "2026";
    return `${year}-${month}-${day}`;
  }

  return str;
}

// Format AHT to MM:SS or clean decimal
function normalizeAHT(rawAHT) {
  if (rawAHT === undefined || rawAHT === null || rawAHT === "") return "-";
  if (rawAHT instanceof Date) {
    const mm = String(rawAHT.getMinutes()).padStart(2, "0");
    const ss = String(rawAHT.getSeconds()).padStart(2, "0");
    return `${mm}:${ss}`;
  }
  if (typeof rawAHT === "number") {
    // If fractional day (e.g. 0.00537 days = ~7.7 mins)
    if (rawAHT < 1) {
      const totalSec = Math.round(rawAHT * 24 * 3600);
      const mins = Math.floor(totalSec / 60);
      const secs = totalSec % 60;
      return `${String(mins).padStart(2, "0")}:${String(secs).padStart(2, "0")}`;
    }
    const mins = Math.floor(rawAHT);
    const secs = Math.round((rawAHT - mins) * 60);
    return `${String(mins).padStart(2, "0")}:${String(secs).padStart(2, "0")}`;
  }
  const str = String(rawAHT).trim();
  if (str.includes("GMT") || str.includes("1899")) {
    const d = new Date(str);
    if (!isNaN(d.getTime())) {
      const mm = String(d.getMinutes()).padStart(2, "0");
      const ss = String(d.getSeconds()).padStart(2, "0");
      return `${mm}:${ss}`;
    }
  }
  return str;
}

class CRMDataService {
  constructor() {
    this.workbook = null;
    this.segments = new Map();
    this.overrides = this.loadOverrides();
    this.customSegments = this.loadCustomSegments();
    this.liveConfig = this.loadLiveConfig();
    this.isSyncing = false;
    
    // 1. Try instant load from persistent compact gzip cache (zero blank screen, < 500ms, < 40MB RAM)
    const cacheLoaded = this.loadParsedCache();

    // Check if live sheet cache exists, otherwise use default
    const initialFile = (this.liveConfig && this.liveConfig.url && fs.existsSync(LIVE_SHEET_DOWNLOAD_PATH))
      ? LIVE_SHEET_DOWNLOAD_PATH
      : DEFAULT_FILE_PATH;

    if (!cacheLoaded) {
      if (fs.existsSync(initialFile)) {
        this.loadWorkbook(initialFile);
      } else {
        console.warn(`File not found: ${initialFile}`);
      }
    }
  }

  saveParsedCache() {
    try {
      const data = {};
      for (const [id, seg] of this.segments.entries()) {
        data[id] = seg;
      }
      const jsonStr = JSON.stringify(data);
      const gzBuffer = zlib.gzipSync(Buffer.from(jsonStr), { level: 9 });
      fs.writeFileSync(COMPACT_CACHE_FILE, gzBuffer);
      console.log(`[Cache] Successfully persisted ${this.segments.size} segments to gzip cache (${(gzBuffer.length / 1024 / 1024).toFixed(2)} MB).`);
      
      try {
        fs.writeFileSync(PARSED_CACHE_FILE, jsonStr, "utf-8");
      } catch (e) {
        // Non-critical local json write
      }
    } catch (e) {
      console.error("[Cache] Error saving parsed cache:", e.message);
    }
  }

  loadParsedCache() {
    try {
      if (fs.existsSync(COMPACT_CACHE_FILE)) {
        const t0 = Date.now();
        const rawGz = fs.readFileSync(COMPACT_CACHE_FILE);
        const jsonStr = zlib.gunzipSync(rawGz).toString("utf-8");
        const data = JSON.parse(jsonStr);
        const map = new Map();
        for (const [id, seg] of Object.entries(data)) {
          if (seg && seg.calls && seg.calls.length > 0) {
            if (seg.filePath) {
              const fileName = seg.filePath.split(/[/\\]/).pop();
              seg.filePath = path.join(__dirname, "..", "downloads", fileName);
            }
            map.set(id, seg);
          }
        }
        if (map.size > 0) {
          this.segments = map;
          console.log(`[Cache] Instant-loaded ${this.segments.size} segments from compact gzip cache in ${Date.now() - t0} ms.`);
          return true;
        }
      }
      if (fs.existsSync(PARSED_CACHE_FILE)) {
        const raw = fs.readFileSync(PARSED_CACHE_FILE, "utf-8");
        const data = JSON.parse(raw);
        const map = new Map();
        for (const [id, seg] of Object.entries(data)) {
          if (seg && seg.calls && seg.calls.length > 0) {
            if (seg.filePath) {
              const fileName = seg.filePath.split(/[/\\]/).pop();
              seg.filePath = path.join(__dirname, "..", "downloads", fileName);
            }
            map.set(id, seg);
          }
        }
        if (map.size > 0) {
          this.segments = map;
          console.log(`[Cache] Instant-loaded ${this.segments.size} segments from persistent cache.`);
          return true;
        }
      }
    } catch (e) {
      console.error("[Cache] Error loading parsed cache:", e.message);
    }
    return false;
  }

  loadOverrides() {
    try {
      if (fs.existsSync(OVERRIDES_FILE)) {
        return JSON.parse(fs.readFileSync(OVERRIDES_FILE, "utf-8"));
      }
    } catch (e) {
      console.error("Error loading overrides:", e);
    }
    return {};
  }

  saveOverrides() {
    try {
      fs.writeFileSync(OVERRIDES_FILE, JSON.stringify(this.overrides, null, 2), "utf-8");
    } catch (e) {
      console.error("Error saving overrides:", e);
    }
  }

  loadCustomSegments() {
    try {
      if (fs.existsSync(SEGMENTS_FILE)) {
        return JSON.parse(fs.readFileSync(SEGMENTS_FILE, "utf-8"));
      }
    } catch (e) {
      console.error("Error loading custom segments:", e);
    }
    return [];
  }

  saveCustomSegments() {
    try {
      fs.writeFileSync(SEGMENTS_FILE, JSON.stringify(this.customSegments, null, 2), "utf-8");
    } catch (e) {
      console.error("Error saving custom segments:", e);
    }
  }

  loadLiveConfig() {
    try {
      if (fs.existsSync(LIVE_CONFIG_FILE)) {
        return JSON.parse(fs.readFileSync(LIVE_CONFIG_FILE, "utf-8"));
      }
    } catch (e) {
      console.error("Error loading live config:", e);
    }
    return { url: null, sheetId: null, lastSyncedAt: null, autoSyncMinutes: 5 };
  }

  saveLiveConfig() {
    try {
      fs.writeFileSync(LIVE_CONFIG_FILE, JSON.stringify(this.liveConfig, null, 2), "utf-8");
    } catch (e) {
      console.error("Error saving live config:", e);
    }
  }

  async syncAllLiveSheets() {
    if (this.isSyncing) {
      console.log("[LiveSync] Sync already running in background, skipping duplicate run.");
      return { success: false, reason: "sync_in_progress" };
    }
    this.isSyncing = true;

    try {
      const liveSheets = [
        {
          id: "o1_to_o4",
          name: "CRM audit sheet - O1 to O4",
          sheetId: "1SV_YMG6wYsp8IvZ66rTjJMtcsbjEYHg4r2L83LAq7aQ",
          filePath: PROJECT_WORKBOOK_PATH
        },
        {
          id: "o5",
          name: "CRM AUTO QA AUDIT - O5",
          sheetId: "17pUelHxCzOBArAhB9WcOkqJPLXy-Z8ouzHYdcDxMyp4",
          filePath: O5_FILE_PATH
        },
        {
          id: "pc_male",
          name: "CRM auto QA - PC Male",
          sheetId: "1tk_9ZS76bcVLxjEhOPbDxdP1pydDL-GhAYG2WG2Y9Ws",
          filePath: PC_MALE_FILE_PATH
        },
        {
          id: "pc_female",
          name: "CRM AUTO QA PC FEMALE",
          sheetId: "13tlfM9yh4ICnHNEcz3ZBwsxU7rOrVloQdpsq_GlaFIU",
          filePath: PC_FEMALE_FILE_PATH
        },
        {
          id: "presales",
          name: "AUTO QA - PRESALES",
          sheetId: "1Djk5-jEOI95zB6sZdgMZZB4-69YYEktcHqeRzWfuJ0A",
          filePath: PRESALES_FILE_PATH
        }
      ];

      for (const cust of this.customSegments) {
        if (cust.sheetUrl && cust.filePath) {
          const match = cust.sheetUrl.match(/spreadsheets\/d\/([a-zA-Z0-9-_]+)/);
          if (match && match[1]) {
            const sheetId = match[1];
            if (!liveSheets.some(s => s.sheetId === sheetId)) {
              liveSheets.push({
                id: cust.id,
                name: cust.name,
                sheetId: sheetId,
                filePath: cust.filePath
              });
            }
          }
        }
      }

      const results = [];
      const updatedFiles = [];

      for (const sheet of liveSheets) {
        const exportUrl = `https://docs.google.com/spreadsheets/d/${sheet.sheetId}/export?format=xlsx`;
        try {
          console.log(`[LiveSync] Checking ${sheet.name} from Google Sheets...`);
          const res = await fetch(exportUrl, {
            headers: { "User-Agent": "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36" },
            redirect: "follow"
          });
          if (res.ok) {
            const buffer = Buffer.from(await res.arrayBuffer());
            let hasChanged = true;
            if (fs.existsSync(sheet.filePath)) {
              const prev = fs.readFileSync(sheet.filePath);
              if (prev.length === buffer.length && prev.equals(buffer)) {
                hasChanged = false;
              }
            }
            if (hasChanged) {
              fs.writeFileSync(sheet.filePath, buffer);
              console.log(`[LiveSync] Successfully saved updated ${sheet.name} (${buffer.length} bytes) to ${sheet.filePath}`);
              if (!updatedFiles.includes(sheet.filePath)) {
                updatedFiles.push(sheet.filePath);
              }
            } else {
              console.log(`[LiveSync] ${sheet.name} content unchanged.`);
            }
            results.push({ id: sheet.id, name: sheet.name, status: "ok", bytes: buffer.length, changed: hasChanged });
          } else {
            console.warn(`[LiveSync] Notice: HTTP ${res.status} for ${sheet.name}. Using cached data.`);
            results.push({ id: sheet.id, name: sheet.name, status: "cached", code: res.status });
          }
        } catch (err) {
          console.error(`[LiveSync] Network error for ${sheet.name}:`, err.message);
          results.push({ id: sheet.id, name: sheet.name, status: "cached", error: err.message });
        }
      }

      // Only parse files that were actually newly downloaded and changed
      if (updatedFiles.length > 0) {
        console.log(`[LiveSync] Re-parsing ${updatedFiles.length} updated file(s) with sheet-level memory isolation...`);
        this.loadWorkbook(DEFAULT_FILE_PATH, updatedFiles);
      } else {
        console.log(`[LiveSync] All files unchanged. Existing memory cache retained at 0 extra RAM.`);
      }

      const now = new Date().toISOString();
      this.liveConfig.lastSyncedAt = now;
      this.liveConfig.connected = true;
      this.liveConfig.syncedSheets = results;
      this.saveLiveConfig();

      return {
        success: true,
        lastSyncedAt: now,
        syncedSheets: results,
        segmentsLoaded: this.segments.size,
        updatedFilesCount: updatedFiles.length
      };
    } finally {
      this.isSyncing = false;
    }
  }

  async syncFromLiveGoogleSheet(url = null) {
    if (!url) {
      return await this.syncAllLiveSheets();
    }

    const targetUrl = url;
    const match = targetUrl.match(/spreadsheets\/d\/([a-zA-Z0-9-_]+)/);
    if (!match || !match[1]) {
      throw new Error("Invalid Google Sheets link. Please provide a standard URL like https://docs.google.com/spreadsheets/d/...");
    }

    const sheetId = match[1];
    const exportUrl = `https://docs.google.com/spreadsheets/d/${sheetId}/export?format=xlsx`;
    console.log(`Downloading custom live sheet from: ${exportUrl}`);

    const response = await fetch(exportUrl, {
      headers: {
        "User-Agent": "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36"
      },
      redirect: "follow"
    });

    if (!response.ok) {
      throw new Error(`Google Sheets export returned status ${response.status} ${response.statusText}. Please verify the sheet is shared as 'Anyone with the link can view'.`);
    }

    const arrayBuffer = await response.arrayBuffer();
    const buffer = Buffer.from(arrayBuffer);
    fs.writeFileSync(LIVE_SHEET_DOWNLOAD_PATH, buffer);
    console.log(`Saved live sheet cache (${buffer.length} bytes) to ${LIVE_SHEET_DOWNLOAD_PATH}`);

    this.liveConfig.url = targetUrl;
    this.liveConfig.sheetId = sheetId;
    this.liveConfig.lastSyncedAt = new Date().toISOString();
    this.saveLiveConfig();

    if (this.fileWorkbooks) {
      this.fileWorkbooks.clear();
    }
    this.loadWorkbook(LIVE_SHEET_DOWNLOAD_PATH);

    return {
      success: true,
      sheetId,
      lastSyncedAt: this.liveConfig.lastSyncedAt,
      segmentsLoaded: this.segments.size
    };
  }

  getWorkbookForFile(filePath) {
    try {
      if (fs.existsSync(filePath)) {
        return XLSX.readFile(filePath, { cellFormula: false, cellDates: true });
      }
    } catch (e) {
      console.error(`Error opening workbook ${filePath}:`, e.message);
    }
    return null;
  }

  loadWorkbook(filePath = DEFAULT_FILE_PATH, targetFiles = null) {
    console.log(`[Workbook] Parsing sheets with memory isolation...`);
    
    // Default built-in segment definitions
    const defaultDefs = [
      { id: "o1-male", name: "O1 Male", sheetName: "Month 1 - Male", category: "Month 1", gender: "Male" },
      { id: "o1-female", name: "O1 Female", sheetName: "Month 1 - Female Updated", category: "Month 1", gender: "Female" },
      { id: "o2-male", name: "O2 Male", sheetName: "Month 2 - Male ", category: "Month 2", gender: "Male" },
      { id: "o2-female", name: "O2 Female", sheetName: "Month 2 - Female updated", category: "Month 2", gender: "Female" },
      { id: "o3-male", name: "O3 Male", sheetName: "Month 3 - Male ", category: "Month 3", gender: "Male" },
      { id: "o3-female", name: "O3 Female", sheetName: "Month 3 - Female Updated", category: "Month 3", gender: "Female" },
      { id: "o4-male", name: "O4 Male", sheetName: "Month 4 - Male", category: "Month 4", gender: "Male" },
      { id: "o4-female", name: "O4 Female", sheetName: "Month 4 - Female Updated", category: "Month 4", gender: "Female" },
      { id: "o5-male", name: "O5 Male", sheetName: "O5+ Male", filePath: O5_FILE_PATH, category: "Month 5", gender: "Male" },
      { id: "o5-female", name: "O5 Female", sheetName: "O5+ Female", filePath: O5_FILE_PATH, category: "Month 5", gender: "Female" },
      { id: "pc-male", name: "PC Male", sheetName: "PC Male - Entire Parameter wise", filePath: PC_MALE_FILE_PATH, category: "PC Segment", gender: "Male" },
      { id: "pc-female", name: "PC Female", sheetName: "Pc Female Accuracy", filePath: PC_FEMALE_FILE_PATH, category: "PC Segment", gender: "Female" },
      { id: "presales-male", name: "Presales Male", sheetName: "Presales - Male (1)", filePath: PRESALES_FILE_PATH, category: "Presales", gender: "Male" },
      { id: "presales-male-oct", name: "Presales Male (Oct)", sheetName: "Presales - Male", filePath: PRESALES_FILE_PATH, category: "Presales", gender: "Male" }
    ];

    // Group definitions by file
    const fileGroups = new Map();
    for (const def of defaultDefs) {
      const f = def.filePath || filePath;
      if (!fileGroups.has(f)) fileGroups.set(f, []);
      fileGroups.get(f).push(def);
    }
    for (const cust of this.customSegments) {
      const f = cust.filePath || filePath;
      if (!fileGroups.has(f)) fileGroups.set(f, []);
      fileGroups.get(f).push(cust);
    }

    let parsedCount = 0;
    for (const [fPath, defs] of fileGroups.entries()) {
      if (targetFiles && !targetFiles.includes(fPath)) {
        continue;
      }
      if (!fs.existsSync(fPath)) {
        console.warn(`[Workbook] File does not exist: ${fPath}`);
        continue;
      }
      console.log(`[Workbook] Reading ${defs.length} segments from ${path.basename(fPath)} sheet-by-sheet...`);
      for (const def of defs) {
        try {
          // Read ONLY this sheet into memory to keep heap strictly < 80MB
          let wb = XLSX.readFile(fPath, {
            sheets: [def.sheetName],
            cellFormula: false,
            cellHTML: false,
            cellStyles: false,
            sheetStubs: false,
            bookDeps: false,
            bookFiles: false,
            bookVBA: false
          });
          const parsed = this.parseSheet(def.sheetName, fPath, def, wb);
          if (parsed) {
            this.segments.set(def.id, parsed);
            parsedCount++;
          }
          wb = null; // Immediately release AST memory
        } catch (err) {
          console.error(`[Workbook] Error parsing sheet "${def.sheetName}" from ${path.basename(fPath)}:`, err.message);
        }
      }
    }

    if (parsedCount > 0) {
      this.saveParsedCache();
      console.log(`[Workbook] Successfully parsed and cached ${parsedCount} segments (Total in memory: ${this.segments.size}).`);
    }
  }

  parseSheet(sheetName, filePath = DEFAULT_FILE_PATH, meta = {}, wbInstance = null) {
    let wb = wbInstance;
    let shouldNullify = false;
    if (!wb) {
      try {
        if (fs.existsSync(filePath)) {
          wb = XLSX.readFile(filePath, {
            sheets: [sheetName],
            cellFormula: false,
            cellHTML: false,
            cellStyles: false,
            sheetStubs: false,
            bookDeps: false,
            bookFiles: false,
            bookVBA: false
          });
          shouldNullify = true;
        }
      } catch (e) {
        console.error(`Error opening workbook ${filePath}:`, e.message);
      }
    }
    if (!wb) wb = this.workbook;

    const ws = wb ? wb.Sheets[sheetName] : null;
    if (!ws) {
      console.warn(`Sheet "${sheetName}" not found in workbook (${filePath}).`);
      if (shouldNullify) wb = null;
      return null;
    }

    const raw = XLSX.utils.sheet_to_json(ws, { header: 1 });
    if (raw.length < 3) return null;

    const r0 = raw[0] || [];
    const r1 = raw[1] || [];

    let dateCol = -1;
    let callIdCol = -1;
    let qaCol = -1;
    let ahtCol = -1;
    let reasoningCol = -1;

    // Word-boundary matching for headers
    for (let c = 0; c < Math.min(12, r0.length); c++) {
      const h0 = String(r0[c] || "").trim().toLowerCase();
      if (callIdCol === -1 && (h0 === "call id" || h0 === "callid" || (h0.includes("call") && h0.includes("id")))) callIdCol = c;
      if (dateCol === -1 && (h0 === "date" || /\bdate\b/i.test(h0))) dateCol = c;
      if (qaCol === -1 && (h0.includes("qa") || h0.includes("auditor"))) qaCol = c;
      if (ahtCol === -1 && (h0 === "aht" || /\baht\b/i.test(h0))) ahtCol = c;
      if (h0.includes("reasoning") || h0.includes("outcome is invalid")) reasoningCol = c;
    }

    // Check row 1 if dateCol or others still not found
    for (let c = 0; c < Math.min(12, r1.length); c++) {
      const h1 = String(r1[c] || "").trim().toLowerCase();
      if (dateCol === -1 && (h1 === "date" || /\bdate\b/i.test(h1))) dateCol = c;
      if (callIdCol === -1 && (h1 === "call id" || (h1.includes("call") && h1.includes("id")))) callIdCol = c;
      if (qaCol === -1 && (h1.includes("qa") || h1.includes("auditor"))) qaCol = c;
      if (ahtCol === -1 && (h1 === "aht" || /\baht\b/i.test(h1))) ahtCol = c;
    }

    // Fallbacks: inspect data content in sample rows
    if (callIdCol === -1) {
      for (let c = 0; c < Math.min(10, r0.length); c++) {
        for (let r = 2; r < Math.min(8, raw.length); r++) {
          const val = String(raw[r] ? raw[r][c] || "" : "");
          if (val.includes("vce-") || /^d\d+-[a-f0-9]+-vce/i.test(val)) {
            callIdCol = c;
            break;
          }
        }
        if (callIdCol !== -1) break;
      }
    }

    if (dateCol === -1) {
      for (let c = 0; c < Math.min(10, r0.length); c++) {
        if (c === callIdCol) continue;
        for (let r = 2; r < Math.min(8, raw.length); r++) {
          const val = raw[r] ? raw[r][c] : null;
          if (val instanceof Date || (typeof val === "number" && val > 40000 && val < 60000)) {
            dateCol = c;
            break;
          }
          if (typeof val === "string" && (val.includes("aug") || val.includes("sep") || val.includes("oct") || /^\d{1,2}[\/\-\.]\d{1,2}/.test(val))) {
            dateCol = c;
            break;
          }
        }
        if (dateCol !== -1) break;
      }
    }

    // Extract parameters
    const parameters = [];
    let currentParam = null;

    for (let c = 0; c < r0.length; c++) {
      const cell0 = r0[c];
      const cell1 = String(r1[c] || "").trim();

      if (cell0 && typeof cell0 === "string" && cell0.trim()) {
        const clean0 = cell0.trim();
        const lower0 = clean0.toLowerCase();
        if (!["sr. no", "sr . no", "sl no", "slno", "s no.", "sr .no", "date", "call id", "qa name", "qa name", "aht", "status"].includes(lower0)) {
          if (!lower0.includes("reasoning") && !lower0.includes("outcome is invalid")) {
            currentParam = {
              id: `p_${parameters.length + 1}`,
              name: clean0.replace(/[\r\n\t]+/g, " ").trim(),
              startCol: c,
              autoCol: -1,
              manualCol: -1,
              errorCol: -1
            };
            parameters.push(currentParam);
          }
        }
      }

      if (currentParam) {
        const h1Lower = cell1.toLowerCase();
        if (h1Lower.includes("auto") && h1Lower.includes("qa")) {
          currentParam.autoCol = c;
        } else if (h1Lower.includes("manual") && h1Lower.includes("qa")) {
          currentParam.manualCol = c;
        } else if (h1Lower.includes("transcript") || h1Lower.includes("error")) {
          currentParam.errorCol = c;
        }
      }
    }

    const validParams = parameters.filter(p => p.autoCol !== -1 && p.manualCol !== -1);

    // Extract calls
    const calls = [];
    const auditorsSet = new Set();
    const datesSet = new Set();

    for (let r = 2; r < raw.length; r++) {
      const row = raw[r];
      if (!row) continue;
      const rawCallId = row[callIdCol];
      if (!rawCallId || String(rawCallId).trim() === "") continue;

      const callId = String(rawCallId).trim();
      const rawDate = row[dateCol];
      const normalizedDate = normalizeDate(rawDate);
      const auditor = row[qaCol] ? String(row[qaCol]).trim() : "Unassigned";
      const aht = normalizeAHT(row[ahtCol]);
      const reasoning = reasoningCol !== -1 && row[reasoningCol] ? String(row[reasoningCol]).trim() : "";

      if (auditor) auditorsSet.add(auditor);
      if (normalizedDate) datesSet.add(normalizedDate);

      // Extract parameter values for this call
      const paramValues = {};
      let hasAnyTranscriptError = false;
      let mismatchCount = 0;

      for (const p of validParams) {
        const autoValRaw = row[p.autoCol];
        const manualValRaw = row[p.manualCol];
        const errorValRaw = p.errorCol !== -1 ? row[p.errorCol] : null;

        const autoStatus = this.normalizeStatus(autoValRaw);
        const manualStatus = this.normalizeStatus(manualValRaw);
        const hasError = this.isTranscriptError(errorValRaw);

        // Check overrides
        const overrideKey = `${meta.id}_${callId}_${p.name}`;
        const finalError = this.overrides[overrideKey] !== undefined 
          ? Boolean(this.overrides[overrideKey]) 
          : hasError;

        if (finalError) hasAnyTranscriptError = true;

        const isMatch = (autoStatus === manualStatus);
        if (!isMatch) mismatchCount++;

        paramValues[p.name] = {
          auto: autoStatus,
          manual: manualStatus,
          transcriptError: finalError,
          isMatch,
          autoRaw: autoValRaw,
          manualRaw: manualValRaw
        };
      }

      // Check call-level override
      const callOverrideKey = `${meta.id}_${callId}`;
      if (this.overrides[callOverrideKey] !== undefined) {
        hasAnyTranscriptError = Boolean(this.overrides[callOverrideKey]);
      }

      // Verify the call has actually been audited (at least 1 parameter cell filled)
      let evalCount = 0;
      for (const p of validParams) {
        const aRaw = row[p.autoCol];
        const mRaw = row[p.manualCol];
        if ((aRaw !== undefined && aRaw !== null && String(aRaw).trim() !== "") ||
            (mRaw !== undefined && mRaw !== null && String(mRaw).trim() !== "")) {
          evalCount++;
        }
      }
      if (evalCount < 1) continue;

      calls.push({
        id: callId,
        date: normalizedDate,
        rawDate,
        auditor,
        aht,
        reasoning,
        mismatchCount,
        hasTranscriptError: hasAnyTranscriptError,
        params: paramValues
      });
    }

    return {
      id: meta.id,
      name: meta.name || sheetName,
      sheetName,
      filePath,
      category: meta.category || "General",
      gender: meta.gender || "All",
      parameters: validParams,
      calls,
      auditors: Array.from(auditorsSet).sort(),
      dates: Array.from(datesSet).filter(Boolean).sort()
    };
  }

  normalizeStatus(val) {
    if (val === undefined || val === null || val === "") return "na";
    let s = String(val).trim().toLowerCase();
    s = s.split("(")[0].trim();
    if (s === "pass" || s === "p" || /^p[ase]{2,}$/.test(s) || s === "p-ass" || s === "pace" || s === "true" || s === "1" || s === "c") {
      return "pass";
    }
    if (s === "fail" || s === "f" || /^f[aisl]{1,5}$/.test(s) || s === "false" || s === "0" || s === "nc") {
      return "fail";
    }
    if (s === "na" || s === "naa" || s === "n/a" || s === "n a" || s === "ma" || s === "n" || s === "null" || s === "-") {
      return "na";
    }
    return s;
  }

  isTranscriptError(val) {
    if (val === undefined || val === null || val === "") return false;
    const s = String(val).trim().toLowerCase();
    return s === "yes" || s === "true" || s === "1" || s === "error" || s === "y";
  }

  getSegmentSheetUrl(id) {
    if (id.startsWith("o1") || id.startsWith("o2") || id.startsWith("o3") || id.startsWith("o4")) {
      return "https://docs.google.com/spreadsheets/d/1SV_YMG6wYsp8IvZ66rTjJMtcsbjEYHg4r2L83LAq7aQ/edit";
    }
    if (id.startsWith("o5")) {
      return "https://docs.google.com/spreadsheets/d/17pUelHxCzOBArAhB9WcOkqJPLXy-Z8ouzHYdcDxMyp4/edit";
    }
    if (id === "pc-male") {
      return "https://docs.google.com/spreadsheets/d/1tk_9ZS76bcVLxjEhOPbDxdP1pydDL-GhAYG2WG2Y9Ws/edit";
    }
    if (id === "pc-female") {
      return "https://docs.google.com/spreadsheets/d/13tlfM9yh4ICnHNEcz3ZBwsxU7rOrVloQdpsq_GlaFIU/edit";
    }
    if (id.startsWith("presales")) {
      return "https://docs.google.com/spreadsheets/d/1Djk5-jEOI95zB6sZdgMZZB4-69YYEktcHqeRzWfuJ0A/edit";
    }
    return null;
  }

  getSegmentsList() {
    const list = [];
    for (const [id, seg] of this.segments.entries()) {
      const overall = this.computeMetrics(seg.calls, seg.parameters, false);
      list.push({
        id,
        name: seg.name,
        category: seg.category,
        gender: seg.gender,
        sheetUrl: seg.sheetUrl || this.getSegmentSheetUrl(id),
        sheetName: seg.sheetName,
        totalCalls: seg.calls.length,
        parametersCount: seg.parameters.length,
        auditorsCount: seg.auditors.length,
        overallAccuracy: overall.accuracy,
        overallRecall: overall.recall,
        overallSpecificity: overall.specificity,
        transcriptErrorsCount: seg.calls.filter(c => c.hasTranscriptError).length,
        minDate: seg.dates[0] || null,
        maxDate: seg.dates[seg.dates.length - 1] || null
      });
    }
    return list;
  }

  getAvailableSheets(filePath = DEFAULT_FILE_PATH) {
    try {
      if (this.fileWorkbooks && this.fileWorkbooks.has(filePath)) {
        return this.fileWorkbooks.get(filePath).SheetNames;
      }
      if (this.workbook && filePath === DEFAULT_FILE_PATH) {
        return this.workbook.SheetNames;
      }
      const wb = XLSX.readFile(filePath, { bookSheets: true });
      return wb.SheetNames;
    } catch (e) {
      console.error("Error reading sheets:", e);
      return [];
    }
  }

  computeMetrics(calls, parameters, excludeTranscriptErrors = false, includeNA = false) {
    let totalTP = 0, totalTF = 0, totalFF = 0, totalFP = 0, totalTNA = 0, totalFNA = 0;
    const paramResults = [];

    for (const p of parameters) {
      let tp = 0, tf = 0, ff = 0, fp = 0, tna = 0, fna = 0;
      let errorCount = 0;

      for (const call of calls) {
        const val = call.params[p.name];
        if (!val) continue;

        if (val.transcriptError) {
          errorCount++;
          if (excludeTranscriptErrors) {
            continue;
          }
        }

        const auto = val.auto;
        const manual = val.manual;

        if (auto === "pass" && manual === "pass") tp++;
        else if (auto === "fail" && manual === "fail") tf++;
        else if (auto === "fail" && manual === "pass") ff++;
        else if (auto === "pass" && manual === "fail") fp++;
        else if (auto === "na" && manual === "na") tna++;
        else if ((auto === "na" && (manual === "pass" || manual === "fail")) || (manual === "na" && (auto === "pass" || auto === "fail"))) fna++;
      }

      const totalDenom = includeNA ? (tp + tf + ff + fp + tna) : (tp + tf + ff + fp);
      const totalNum = includeNA ? (tp + tf + tna) : (tp + tf);
      const accuracy = totalDenom > 0 ? totalNum / totalDenom : 0;
      
      const recallDenom = tp + ff;
      const recall = recallDenom > 0 ? tp / recallDenom : null;

      const specDenom = tf + fp;
      const specificity = specDenom > 0 ? tf / specDenom : null;

      const naccDenom = tna + fna;
      const nacc = naccDenom > 0 ? tna / naccDenom : null;

      totalTP += tp;
      totalTF += tf;
      totalFF += ff;
      totalFP += fp;
      totalTNA += tna;
      totalFNA += fna;

      paramResults.push({
        name: p.name,
        accuracy: +(accuracy * 100).toFixed(2),
        recall: recall !== null ? +(recall * 100).toFixed(2) : null,
        specificity: specificity !== null ? +(specificity * 100).toFixed(2) : null,
        nacc: nacc !== null ? +(nacc * 100).toFixed(2) : null,
        truePass: tp,
        trueFail: tf,
        falseFail: ff,
        falsePass: fp,
        trueNA: tna,
        falseNA: fna,
        totalEvaluated: totalDenom,
        disagreements: ff + fp,
        transcriptErrors: errorCount,
        status: accuracy >= 0.9 ? "excellent" : accuracy >= 0.8 ? "warning" : "critical"
      });
    }

    const overallDenom = includeNA ? (totalTP + totalTF + totalFF + totalFP + totalTNA) : (totalTP + totalTF + totalFF + totalFP);
    const overallNum = includeNA ? (totalTP + totalTF + totalTNA) : (totalTP + totalTF);
    const overallAcc = overallDenom > 0 ? overallNum / overallDenom : 0;
    const overallRecall = (totalTP + totalFF) > 0 ? totalTP / (totalTP + totalFF) : 0;
    const overallSpec = (totalTF + totalFP) > 0 ? totalTF / (totalTF + totalFP) : 0;

    return {
      accuracy: +(overallAcc * 100).toFixed(2),
      recall: +(overallRecall * 100).toFixed(2),
      specificity: +(overallSpec * 100).toFixed(2),
      totalTP,
      totalTF,
      totalFF,
      totalFP,
      totalTNA,
      totalFNA,
      parameters: paramResults
    };
  }

  // Ultra-fast compact full data endpoint for zero-latency client-side reactive engine
  getSegmentFullData(segmentId) {
    const seg = this.segments.get(segmentId);
    if (!seg) {
      throw new Error(`Segment "${segmentId}" not found`);
    }

    // Available months with call counts
    const monthCounts = {};
    for (const c of seg.calls) {
      if (c.date && c.date.length >= 7) {
        const ym = c.date.substring(0, 7);
        if (/^\d{4}-\d{2}$/.test(ym)) {
          monthCounts[ym] = (monthCounts[ym] || 0) + 1;
        }
      }
    }
    const monthNames = {
      "01": "Jan", "02": "Feb", "03": "Mar", "04": "Apr", "05": "May", "06": "Jun",
      "07": "Jul", "08": "Aug", "09": "Sep", "10": "Oct", "11": "Nov", "12": "Dec"
    };
    const availableMonths = Object.keys(monthCounts).sort().map(ym => {
      const [y, m] = ym.split("-");
      const shortYear = y.slice(-2);
      const label = `${monthNames[m] || m} '${shortYear}`;
      const lastDay = new Date(parseInt(y, 10), parseInt(m, 10), 0).getDate();
      const lastDayStr = String(lastDay).padStart(2, "0");
      return {
        key: ym,
        label,
        count: monthCounts[ym],
        startDate: `${ym}-01`,
        endDate: `${ym}-${lastDayStr}`
      };
    });

    const paramNames = seg.parameters.map(p => p.name);
    const codeMap = { pass: 1, fail: 2, na: 3 };

    // Compact call encoding: [ id, date, auditor, aht, mismatchCount, hasTranscriptError, pArr ]
    const compactCalls = seg.calls.map(c => {
      const pArr = [];
      for (const pName of paramNames) {
        const val = c.params[pName];
        if (!val) {
          pArr.push([0, 0, 0]);
        } else {
          pArr.push([
            codeMap[val.auto] || 0,
            codeMap[val.manual] || 0,
            val.transcriptError ? 1 : 0
          ]);
        }
      }
      return [
        c.id,
        c.date || "",
        c.auditor || "Unassigned",
        c.aht || "-",
        c.mismatchCount,
        c.hasTranscriptError ? 1 : 0,
        pArr
      ];
    });

    return {
      segment: {
        id: seg.id,
        name: seg.name,
        category: seg.category,
        gender: seg.gender,
        totalCalls: seg.calls.length
      },
      parameters: seg.parameters.map(p => ({ id: p.id, name: p.name })),
      auditors: seg.auditors,
      availableMonths,
      calls: compactCalls
    };
  }

  querySegment(segmentId, query = {}) {
    const seg = this.segments.get(segmentId);
    if (!seg) {
      throw new Error(`Segment "${segmentId}" not found`);
    }

    const {
      startDate,
      endDate,
      auditor,
      search,
      excludeTranscriptErrors = "true",
      includeNA = "true",
      parameter,
      onlyDiscrepancies = "false",
      page = 1,
      pageSize = 50
    } = query;

    const isExcludeErrors = String(excludeTranscriptErrors) === "true";
    const isIncludeNA = String(includeNA) === "true";
    const isOnlyDiscrepancies = String(onlyDiscrepancies) === "true";

    // Standardize query dates if passed in other formats
    const normStart = normalizeDate(startDate) || startDate;
    const normEnd = normalizeDate(endDate) || endDate;

    // Filter calls
    let filteredCalls = seg.calls.filter(call => {
      // Date filter
      if (normStart && call.date && call.date < normStart) return false;
      if (normEnd && call.date && call.date > normEnd) return false;

      // Auditor filter
      if (auditor && auditor !== "all") {
        const auditorLower = auditor.toLowerCase();
        if (!call.auditor.toLowerCase().includes(auditorLower)) return false;
      }

      // Search (Call ID or reasoning)
      if (search && search.trim() !== "") {
        const term = search.toLowerCase().trim();
        const matchesId = call.id.toLowerCase().includes(term);
        const matchesAuditor = call.auditor.toLowerCase().includes(term);
        const matchesReasoning = call.reasoning.toLowerCase().includes(term);
        if (!matchesId && !matchesAuditor && !matchesReasoning) return false;
      }

      // Filter by parameter discrepancies if specified
      if (parameter) {
        const pVal = call.params[parameter];
        if (!pVal || pVal.isMatch) return false;
      }

      // Filter by only discrepancies
      if (isOnlyDiscrepancies && call.mismatchCount === 0) {
        return false;
      }

      return true;
    });

    // Compute metrics on filtered calls
    const metrics = this.computeMetrics(filteredCalls, seg.parameters, isExcludeErrors, isIncludeNA);

    // Auditor breakdown for charts
    const auditorStatsMap = new Map();
    for (const call of filteredCalls) {
      if (!auditorStatsMap.has(call.auditor)) {
        auditorStatsMap.set(call.auditor, { auditor: call.auditor, totalCalls: 0, disagreements: 0, errors: 0 });
      }
      const st = auditorStatsMap.get(call.auditor);
      st.totalCalls++;
      st.disagreements += call.mismatchCount;
      if (call.hasTranscriptError) st.errors++;
    }
    const auditorBreakdown = Array.from(auditorStatsMap.values()).map(a => ({
      ...a,
      accuracyRate: a.totalCalls > 0 ? +((1 - a.disagreements / (a.totalCalls * seg.parameters.length || 1)) * 100).toFixed(1) : 100
    })).sort((a, b) => b.totalCalls - a.totalCalls);

    // Date trend breakdown
    const dateStatsMap = new Map();
    for (const call of filteredCalls) {
      if (!call.date) continue;
      if (!dateStatsMap.has(call.date)) {
        dateStatsMap.set(call.date, { date: call.date, calls: 0, mismatches: 0 });
      }
      const dst = dateStatsMap.get(call.date);
      dst.calls++;
      dst.mismatches += call.mismatchCount;
    }
    const dateTrend = Array.from(dateStatsMap.values())
      .sort((a, b) => a.date.localeCompare(b.date))
      .map(d => ({
        date: d.date,
        calls: d.calls,
        accuracy: +(Math.max(0, 100 - (d.mismatches / (d.calls * seg.parameters.length || 1)) * 100)).toFixed(1)
      }));

    // Pagination for calls
    const pg = Math.max(1, parseInt(page, 10));
    const pSize = Math.max(1, parseInt(pageSize, 10));
    const paginatedCalls = filteredCalls.slice((pg - 1) * pSize, pg * pSize).map(c => ({
      id: c.id,
      date: c.date,
      auditor: c.auditor,
      aht: c.aht,
      mismatchCount: c.mismatchCount,
      hasTranscriptError: c.hasTranscriptError,
      reasoning: c.reasoning.substring(0, 180) + (c.reasoning.length > 180 ? "..." : "")
    }));

    return {
      segment: {
        id: seg.id,
        name: seg.name,
        category: seg.category,
        gender: seg.gender,
        totalDatasetCalls: seg.calls.length
      },
      filtersApplied: {
        startDate: startDate || null,
        endDate: endDate || null,
        auditor: auditor || "all",
        search: search || "",
        excludeTranscriptErrors: isExcludeErrors,
        includeNA: isIncludeNA,
        onlyDiscrepancies: isOnlyDiscrepancies,
        parameter: parameter || null
      },
      summary: {
        filteredCallsCount: filteredCalls.length,
        totalDisagreements: metrics.parameters.reduce((sum, p) => sum + p.disagreements, 0),
        transcriptErrorsCount: filteredCalls.filter(c => c.hasTranscriptError).length,
        accuracy: metrics.accuracy,
        recall: metrics.recall,
        specificity: metrics.specificity,
        excludeTranscriptErrors: isExcludeErrors,
        includeNA: isIncludeNA
      },
      confusionMatrix: {
        truePass: metrics.totalTP,
        trueFail: metrics.totalTF,
        falseFail: metrics.totalFF,
        falsePass: metrics.totalFP,
        trueNA: metrics.totalTNA,
        falseNA: metrics.totalFNA
      },
      verticalAccuracy: metrics.parameters,
      auditorBreakdown,
      dateTrend,
      allAuditors: seg.auditors,
      allDates: seg.dates,
      callsPagination: {
        page: pg,
        pageSize: pSize,
        totalPages: Math.ceil(filteredCalls.length / pSize) || 1,
        totalCalls: filteredCalls.length,
        calls: paginatedCalls
      }
    };
  }

  getCallDetails(segmentId, callId) {
    const seg = this.segments.get(segmentId);
    if (!seg) throw new Error(`Segment "${segmentId}" not found`);
    const call = seg.calls.find(c => c.id === callId);
    if (!call) throw new Error(`Call "${callId}" not found in segment "${segmentId}"`);

    const paramDetails = [];
    for (const p of seg.parameters) {
      const val = call.params[p.name] || {
        auto: "na",
        manual: "na",
        transcriptError: false,
        isMatch: true
      };
      paramDetails.push({
        id: p.id,
        name: p.name,
        auto: val.auto,
        manual: val.manual,
        transcriptError: val.transcriptError,
        isMatch: val.isMatch,
        autoRaw: val.autoRaw,
        manualRaw: val.manualRaw
      });
    }

    return {
      callId: call.id,
      date: call.date,
      rawDate: call.rawDate,
      auditor: call.auditor,
      aht: call.aht,
      reasoning: call.reasoning,
      hasTranscriptError: call.hasTranscriptError,
      mismatchCount: call.mismatchCount,
      segmentId,
      parameters: paramDetails
    };
  }

  toggleTranscriptError(segmentId, callId, paramName = null, isError = null) {
    const seg = this.segments.get(segmentId);
    if (!seg) throw new Error(`Segment "${segmentId}" not found`);

    const call = seg.calls.find(c => c.id === callId);
    if (!call) throw new Error(`Call "${callId}" not found in segment "${segmentId}"`);

    if (paramName) {
      const key = `${segmentId}_${callId}_${paramName}`;
      const current = call.params[paramName] ? call.params[paramName].transcriptError : false;
      const nextVal = isError !== null ? Boolean(isError) : !current;
      this.overrides[key] = nextVal;
      if (call.params[paramName]) {
        call.params[paramName].transcriptError = nextVal;
      }
      call.hasTranscriptError = Object.values(call.params).some(p => p.transcriptError);
    } else {
      const key = `${segmentId}_${callId}`;
      const current = call.hasTranscriptError;
      const nextVal = isError !== null ? Boolean(isError) : !current;
      this.overrides[key] = nextVal;
      call.hasTranscriptError = nextVal;
      for (const p of Object.keys(call.params)) {
        call.params[p].transcriptError = nextVal;
        this.overrides[`${segmentId}_${callId}_${p}`] = nextVal;
      }
    }

    this.saveOverrides();

    return {
      success: true,
      callId,
      paramName,
      hasTranscriptError: call.hasTranscriptError
    };
  }

  async getSheetsFromUrl(url) {
    if (!url) throw new Error("Google Sheet URL is required");
    const match = url.match(/spreadsheets\/d\/([a-zA-Z0-9-_]+)/);
    if (!match || !match[1]) {
      throw new Error("Invalid Google Sheets link. Please provide a standard URL like https://docs.google.com/spreadsheets/d/...");
    }
    const sheetId = match[1];
    const targetFile = path.join(__dirname, "..", "downloads", `sheet_${sheetId}.xlsx`);
    
    let downloaded = false;
    const exportUrl = `https://docs.google.com/spreadsheets/d/${sheetId}/export?format=xlsx`;
    try {
      const res = await fetch(exportUrl, {
        headers: { "User-Agent": "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36" },
        redirect: "follow"
      });
      if (res.ok) {
        const buffer = Buffer.from(await res.arrayBuffer());
        fs.writeFileSync(targetFile, buffer);
        downloaded = true;
      }
    } catch (e) {
      // Ignore network error and fall back to CLI
    }

    if (!downloaded) {
      try {
        const { execSync } = require("child_process");
        execSync(`gsheets readonly export ${sheetId} "${targetFile}" --format xlsx`, { shell: "powershell.exe", stdio: "ignore" });
        if (fs.existsSync(targetFile)) downloaded = true;
      } catch (cliErr) {
        console.error("CLI export error:", cliErr.message);
      }
    }

    if (!downloaded || !fs.existsSync(targetFile)) {
      throw new Error("Could not export Google Sheet. Please verify the URL or ensure link sharing allows access.");
    }

    const wb = XLSX.readFile(targetFile, { cellFormula: false });
    return {
      success: true,
      sheetId,
      filePath: targetFile,
      sheets: wb.SheetNames
    };
  }

  addCustomSegment({ id, name, sheetName, filePath = DEFAULT_FILE_PATH, sheetUrl = null, category = "Custom", gender = "All" }) {
    if (!id || !name || !sheetName) {
      throw new Error("Missing required segment information (id, name, sheetName)");
    }

    const cleanId = id.toLowerCase().replace(/[^a-z0-9_-]/g, "-");
    const meta = { id: cleanId, name, sheetName, filePath, sheetUrl, category, gender };

    // Invalidate cached workbooks so fresh file is read
    if (this.fileWorkbooks) {
      this.fileWorkbooks.delete(filePath);
    }

    const parsed = this.parseSheet(sheetName, filePath, meta);
    if (!parsed) {
      throw new Error(`Could not parse sheet "${sheetName}". Please ensure it contains Call ID and QA parameters.`);
    }

    this.segments.set(cleanId, parsed);

    const existingIdx = this.customSegments.findIndex(s => s.id === cleanId);
    if (existingIdx >= 0) {
      this.customSegments[existingIdx] = meta;
    } else {
      this.customSegments.push(meta);
    }
    this.saveCustomSegments();

    return {
      success: true,
      segment: {
        id: cleanId,
        name,
        sheetName,
        totalCalls: parsed.calls.length,
        parametersCount: parsed.parameters.length
      }
    };
  }
}

const service = new CRMDataService();
module.exports = service;
