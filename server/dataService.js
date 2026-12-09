// Dashboard data service: loads, syncs and serves the 14 audit segments.
// Parsing rules live in rules.js / sheetParser.js (shared with the pipeline).
const XLSX = require("xlsx");
const path = require("path");
const fs = require("fs");
const zlib = require("zlib");
const crypto = require("crypto");
const { parseRows } = require("./sheetParser");
const { SEGMENTS, LIVE_SHEETS, sheetUrlFor } = require("./segments");
const store = require("./store");
const googleAuth = require("./googleAuth");

const CACHE_VERSION = 5; // bump whenever the parsed shape or the parsing rules change
const DOWNLOADS_DIR = process.env.DOWNLOADS_DIR ? path.resolve(process.env.DOWNLOADS_DIR) : path.join(__dirname, "..", "downloads");
const COMPACT_CACHE_FILE = process.env.CACHE_FILE ? path.resolve(process.env.CACHE_FILE) : path.join(__dirname, "compact_cache.json.gz");
const SYNC_TIMEOUT_MS = 90 * 1000;
const CSV_TIMEOUT_MS = 60 * 1000;
const STALE_LOCK_MS = 15 * 60 * 1000;
// sync_state.json can be restored from remote storage after a restart, but the downloaded
// sheets are not; a sheet last synced before this boot is therefore treated as stale.
const BOOT_AT = Date.now();
const MAX_EXPORT_BYTES = 60 * 1024 * 1024;

async function mapLimit(items, limit, fn) {
  const out = new Array(items.length);
  let idx = 0;
  async function worker() {
    while (idx < items.length) {
      const i = idx++;
      out[i] = await fn(items[i], i);
    }
  }
  await Promise.all(Array.from({ length: Math.min(limit, items.length) }, worker));
  return out;
}

const READ_OPTS = {
  cellFormula: false,
  cellHTML: false,
  cellStyles: false,
  sheetStubs: false,
  bookDeps: false,
  bookFiles: false,
  bookVBA: false
};

// ---------------------------------------------------------------------------
// File helpers
// ---------------------------------------------------------------------------
const ALLOWED_DIRS = () => [DOWNLOADS_DIR, store.UPLOADS_DIR];

// Resolve a bare file name inside the allowed data folders only. Never accepts paths.
function resolveDataFile(fileName) {
  if (!fileName || typeof fileName !== "string") return null;
  const base = path.basename(fileName);
  if (base !== fileName || !/^[\w .()\-]+\.(xlsx|xls|csv)$/i.test(base)) return null;
  for (const dir of ALLOWED_DIRS()) {
    const full = path.join(dir, base);
    if (fs.existsSync(full)) return full;
  }
  return null;
}

function listSheetNames(filePath) {
  // bookSheets reads only the workbook index, not the sheet contents
  return XLSX.readFile(filePath, { bookSheets: true }).SheetNames;
}

function pickSheetName(available, candidates) {
  for (const c of candidates) {
    if (available.includes(c)) return c;
  }
  const norm = s => s.trim().toLowerCase().replace(/\s+/g, " ");
  for (const c of candidates) {
    const hit = available.find(a => norm(a) === norm(c));
    if (hit) return hit;
  }
  return null;
}

// A real xlsx export is a zip file; a Google login or error page is HTML.
function isXlsxBuffer(buf) {
  return buf && buf.length > 4 && buf[0] === 0x50 && buf[1] === 0x4b;
}

async function downloadSheetExport(sheetId) {
  const url = `https://docs.google.com/spreadsheets/d/${encodeURIComponent(sheetId)}/export?format=xlsx`;
  const headers = await googleAuth.authHeaders();
  const res = await fetch(url, { headers, redirect: "follow", signal: AbortSignal.timeout(SYNC_TIMEOUT_MS) });
  if (!res.ok) {
    const sa = googleAuth.serviceAccountEmail();
    const hint = res.status === 401 || res.status === 403 || res.status === 404
      ? (sa ? "sheet is not shared with the service account" : "sheet is not shared as 'Anyone with the link can view'")
      : `HTTP ${res.status}`;
    throw Object.assign(new Error(hint), { code: res.status });
  }
  const len = Number(res.headers.get("content-length") || 0);
  if (len > MAX_EXPORT_BYTES) throw new Error(`export too large (${len} bytes)`);
  const buf = Buffer.from(await res.arrayBuffer());
  if (!isXlsxBuffer(buf)) {
    throw new Error("Google returned a web page instead of an Excel file (sheet is probably not public, or you were signed out)");
  }
  return buf;
}

function sha256(buf) {
  return crypto.createHash("sha256").update(buf).digest("hex");
}

function fileSha256(filePath) {
  return fs.existsSync(filePath) ? sha256(fs.readFileSync(filePath)) : null;
}

function writeFileAtomic(filePath, buf) {
  const tmp = `${filePath}.tmp-${process.pid}`;
  fs.writeFileSync(tmp, buf);
  fs.renameSync(tmp, filePath);
}

// Fast tab discovery for public Google Sheets (lists visible tabs & gids in ~1s)
async function fetchSheetTabMap(sheetId) {
  const url = `https://docs.google.com/spreadsheets/d/${encodeURIComponent(sheetId)}/htmlview`;
  const res = await fetch(url, { redirect: "follow", signal: AbortSignal.timeout(20000) });
  if (!res.ok) return null;
  const html = await res.text();
  if (!html.includes("items.push(")) return null;
  const tabs = [];
  for (const m of html.matchAll(/items\.push\(\{name:\s*"([^"]+)",\s*pageUrl:[^}]*gid=(\d+)/g)) {
    let name = m[1];
    try { name = JSON.parse(`"${m[1]}"`); } catch (e) { /* keep raw */ }
    tabs.push({ name, gid: m[2] });
  }
  return tabs.length ? tabs : null;
}

async function downloadTabCsv(sheetId, gid) {
  const url = `https://docs.google.com/spreadsheets/d/${encodeURIComponent(sheetId)}/export?format=csv&gid=${encodeURIComponent(gid)}`;
  const headers = await googleAuth.authHeaders();
  const res = await fetch(url, { headers, redirect: "follow", signal: AbortSignal.timeout(CSV_TIMEOUT_MS) });
  if (!res.ok) throw Object.assign(new Error(`HTTP ${res.status}`), { code: res.status });
  const len = Number(res.headers.get("content-length") || 0);
  if (len > MAX_EXPORT_BYTES) throw new Error(`export too large (${len} bytes)`);
  const buf = Buffer.from(await res.arrayBuffer());
  const head = buf.slice(0, 128).toString("utf-8").trimStart().toLowerCase();
  if (head.startsWith("<!doctype") || head.startsWith("<html")) {
    throw new Error("Google returned a web page instead of a CSV export");
  }
  return buf;
}

// ---------------------------------------------------------------------------
// Metrics (Section 3.3). Pass is the positive class.
// ---------------------------------------------------------------------------
function confusion(calls, paramNames, { excludeErrors = false } = {}) {
  const t = { tp: 0, tf: 0, ff: 0, fp: 0, tna: 0, fna: 0 };
  for (const c of calls) {
    for (const name of paramNames) {
      const v = c.params[name];
      if (!v) continue;
      if (excludeErrors && v.error) continue;
      const k = v.auto + v.manual;
      if (k === "PP") t.tp++;
      else if (k === "FF") t.tf++;
      else if (k === "FP") t.ff++;
      else if (k === "PF") t.fp++;
      else if (k === "NN") t.tna++;
      else if (k === "NP" || k === "NF" || k === "PN" || k === "FN") t.fna++;
    }
  }
  return t;
}

function rates(t) {
  const pct = (n, d) => (d > 0 ? +((n / d) * 100).toFixed(2) : null);
  return {
    accuracy: pct(t.tp + t.tf, t.tp + t.tf + t.ff + t.fp),
    recall: pct(t.tp, t.tp + t.ff),
    specificity: pct(t.tf, t.tf + t.fp)
  };
}


// ---------------------------------------------------------------------------
// Compact cache encoding: calls are stored as arrays and parameters by position,
// so parameter names are not repeated on every row (24 MB -> about 5 MB of JSON).
// call: [id, row, date, rawDate, auditor, aht, reasoning, disagreements, hasError, params]
// params[i]: 0 (not evaluated) or [auto, manual, error, autoRaw?, manualRaw?]
// ---------------------------------------------------------------------------
function packSegment(seg) {
  const names = seg.parameters.map(p => p.name);
  const calls = seg.calls.map(c => [
    c.id, c.row, c.date, c.rawDate, c.auditor, c.aht, c.reasoning, c.disagreements, c.hasTranscriptError ? 1 : 0,
    names.map(n => {
      const v = c.params[n];
      if (!v) return 0;
      const a = [v.auto, v.manual, v.error ? 1 : 0];
      if (v.autoRaw !== undefined || v.manualRaw !== undefined) a.push(v.autoRaw === undefined ? "\u0000" : v.autoRaw, v.manualRaw === undefined ? "\u0000" : v.manualRaw);
      return a;
    })
  ]);
  return { ...seg, calls, packed: 1 };
}

function unpackSegment(seg) {
  if (!seg.packed) return seg;
  const names = seg.parameters.map(p => p.name);
  const calls = seg.calls.map(r => {
    const params = {};
    r[9].forEach((v, i) => {
      if (!v) return;
      const e = { auto: v[0], manual: v[1], error: v[2] === 1 };
      if (v.length > 3) {
        if (v[3] !== "\u0000") e.autoRaw = v[3];
        if (v[4] !== "\u0000") e.manualRaw = v[4];
      }
      params[names[i]] = e;
    });
    return { id: r[0], row: r[1], date: r[2], rawDate: r[3], auditor: r[4], aht: r[5], reasoning: r[6], disagreements: r[7], hasTranscriptError: r[8] === 1, params };
  });
  const out = { ...seg, calls };
  delete out.packed;
  return out;
}

// ---------------------------------------------------------------------------
class CRMDataService {
  constructor() {
    this.segments = new Map();
    this.overrides = store.readJson("overrides.json", {});
    this.customSegments = store.readJson("custom_segments.json", []);
    this.syncState = store.readJson("sync_state.json", { lastAttemptAt: null, lastSuccessAt: null, sheets: {} });
    this.syncing = null; // { startedAt } while a sync is running
    this.dataVersion = 0;

    if (!this.loadCache()) {
      console.log("[Boot] No compatible cache; parsing workbooks sheet by sheet.");
      this.parseFiles(null);
    }
  }

  reloadStoreState() {
    this.overrides = store.readJson("overrides.json", {});
    this.customSegments = store.readJson("custom_segments.json", []);
    this.syncState = store.readJson("sync_state.json", { lastAttemptAt: null, lastSuccessAt: null, sheets: {} });
    this.applyOverridesToAll();
    const missingFiles = [...new Set(this.customSegments.filter(c => !this.segments.has(c.id)).map(c => c.fileName))];
    if (missingFiles.length) this.parseFiles(missingFiles);
    this.dataVersion++;
  }

  allSegmentDefs() {
    return [...SEGMENTS, ...this.customSegments.map(c => ({ ...c, sheetNames: [c.sheetName], custom: true }))];
  }

  // ----- cache -----------------------------------------------------------
  loadCache() {
    try {
      if (!fs.existsSync(COMPACT_CACHE_FILE)) return false;
      const t0 = Date.now();
      const data = JSON.parse(zlib.gunzipSync(fs.readFileSync(COMPACT_CACHE_FILE)).toString("utf-8"));
      if (data.version !== CACHE_VERSION || !data.segments) {
        console.log(`[Cache] Ignoring cache version ${data.version} (expected ${CACHE_VERSION}).`);
        return false;
      }
      for (const [id, seg] of Object.entries(data.segments)) this.segments.set(id, unpackSegment(seg));
      this.applyOverridesToAll();
      this.dataVersion++;
      console.log(`[Cache] Loaded ${this.segments.size} segments in ${Date.now() - t0} ms.`);
      return this.segments.size > 0;
    } catch (e) {
      console.error("[Cache] Could not load cache:", e.message);
      return false;
    }
  }

  saveCache() {
    try {
      const segments = {};
      for (const [id, seg] of this.segments) segments[id] = packSegment(seg);
      const payload = { version: CACHE_VERSION, savedAt: new Date().toISOString(), segments };
      const gz = zlib.gzipSync(Buffer.from(JSON.stringify(payload)), { level: 6 });
      writeFileAtomic(COMPACT_CACHE_FILE, gz);
      console.log(`[Cache] Saved ${this.segments.size} segments (${(gz.length / 1048576).toFixed(2)} MB).`);
    } catch (e) {
      console.error("[Cache] Could not save cache:", e.message);
    }
  }

  // ----- parsing -----------------------------------------------------------
  // Parses every segment whose file is in `fileNames` (null = all), reading only target sheets per workbook.
  parseFiles(fileNames) {
    const byFile = new Map();
    for (const def of this.allSegmentDefs()) {
      if (fileNames && !fileNames.includes(def.fileName)) continue;
      if (!byFile.has(def.fileName)) byFile.set(def.fileName, []);
      byFile.get(def.fileName).push(def);
    }
    let parsed = 0;
    for (const [fileName, defs] of byFile) {
      const filePath = resolveDataFile(fileName);
      if (!filePath) {
        console.warn(`[Parse] File not found: ${fileName}`);
        defs.forEach(d => this.setSegmentError(d, `File ${fileName} not found`));
        continue;
      }
      let available = [];
      try { available = listSheetNames(filePath); } catch (e) {
        defs.forEach(d => this.setSegmentError(d, `Could not open ${fileName}: ${e.message}`));
        continue;
      }
      for (const def of defs) {
        const sheetName = pickSheetName(available, def.sheetNames);
        if (!sheetName) {
          this.setSegmentError(def, `None of the tabs [${def.sheetNames.join(" | ")}] exist in ${fileName}`);
          continue;
        }
        let wb = null;
        try {
          // Load one sheet at a time to stay well within Render's 512 MB RAM ceiling
          wb = XLSX.readFile(filePath, { ...READ_OPTS, sheets: [sheetName] });
          const ws = wb.Sheets[sheetName];
          const rows = ws ? XLSX.utils.sheet_to_json(ws, { header: 1, raw: true }) : null;
          wb = null;
          const result = parseRows(rows, { segmentId: def.id, overrides: this.overrides });
          if (!result) {
            this.setSegmentError(def, `Tab "${sheetName}" has no data rows`);
            continue;
          }
          this.segments.set(def.id, this.buildSegment(def, sheetName, result));
          parsed++;
        } catch (e) {
          console.error(`[Parse] ${def.id}:`, e.message);
          this.setSegmentError(def, e.message);
        } finally {
          wb = null;
        }
      }
    }
    if (parsed > 0) {
      this.dataVersion++;
      this.saveCache();
    }
    return parsed;
  }

  buildSegment(def, sheetName, result) {
    const dates = result.calls.map(c => c.date).filter(Boolean).sort();
    const auditors = [...new Set(result.calls.map(c => c.auditor))].sort();
    return {
      id: def.id,
      name: def.name,
      category: def.category || "Custom",
      gender: def.gender || "All",
      fileName: def.fileName,
      sheetName,
      sheetUrl: def.sheetUrl || sheetUrlFor(def.fileName),
      parameters: result.parameters,
      parametersWithoutManual: result.parametersWithoutManual,
      calls: result.calls,
      uniqueCalls: result.uniqueCalls,
      auditors,
      minDate: dates[0] || null,
      maxDate: dates[dates.length - 1] || null,
      issues: result.issues,
      parsedAt: new Date().toISOString(),
      error: null
    };
  }

  setSegmentError(def, message) {
    console.warn(`[Parse] ${def.id}: ${message}`);
    const existing = this.segments.get(def.id);
    if (existing) existing.error = message; // keep last good data, but surface the problem
    this.dataVersion++;
  }

  // Applies only the overrides that exist (keys are "<segment>_<callId>" or "<segment>_<callId>_<parameter>")
  applyOverridesToAll() {
    const keys = Object.keys(this.overrides);
    if (!keys.length) return;
    for (const seg of this.segments.values()) {
      const prefix = `${seg.id}_`;
      const mine = keys.filter(k => k.startsWith(prefix));
      if (!mine.length) continue;
      const byCall = new Map();
      for (const c of seg.calls) {
        if (!byCall.has(c.id)) byCall.set(c.id, []);
        byCall.get(c.id).push(c);
      }
      const touched = new Set();
      // parameter-level first
      for (const c of seg.calls) {
        for (const name of Object.keys(c.params)) {
          const k = `${prefix}${c.id}_${name}`;
          if (this.overrides[k] !== undefined) { c.params[name].error = Boolean(this.overrides[k]); touched.add(c); }
        }
        if (this.overrides[`${prefix}${c.id}`] !== undefined) touched.add(c);
      }
      for (const c of touched) {
        const ck = `${prefix}${c.id}`;
        c.hasTranscriptError = this.overrides[ck] !== undefined
          ? Boolean(this.overrides[ck])
          : Object.values(c.params).some(v => v.error);
      }
    }
  }

  // ----- live sync ---------------------------------------------------------
  liveSheetList() {
    const list = LIVE_SHEETS.map(s => ({ ...s }));
    for (const cust of this.customSegments) {
      const m = (cust.sheetUrl || "").match(/spreadsheets\/d\/([a-zA-Z0-9_-]+)/);
      // A custom sheet always syncs into its own file, never over a built-in workbook
      if (m && cust.fileName === `sheet_${m[1]}.xlsx` && !list.some(s => s.sheetId === m[1])) {
        list.push({ id: cust.id, name: cust.name, sheetId: m[1], fileName: cust.fileName });
      }
    }
    return list;
  }

  async syncOneSheet(sheet) {
    const target = path.join(DOWNLOADS_DIR, path.basename(sheet.fileName));
    const defs = this.allSegmentDefs().filter(d => d.fileName === sheet.fileName);

    // Fast path: for public workbooks where all required tabs are visible, export only those tabs as CSV (~2-6s vs ~40s xlsx)
    if (!googleAuth.serviceAccountEmail() && defs.length > 0) {
      try {
        const tabs = await fetchSheetTabMap(sheet.sheetId);
        if (tabs) {
          const available = tabs.map(t => t.name);
          const resolved = defs.map(def => {
            const name = pickSheetName(available, def.sheetNames);
            const tab = name ? tabs.find(t => t.name === name) : null;
            return { def, tab };
          });
          if (resolved.every(r => r.tab)) {
            this.syncState.tabHashes = this.syncState.tabHashes || {};
            let totalBytes = 0;
            let anyTabChanged = false;
            await mapLimit(resolved, 2, async ({ def, tab }) => {
              let csvBuf = await downloadTabCsv(sheet.sheetId, tab.gid);
              totalBytes += csvBuf.length;
              const h = sha256(csvBuf);
              // Skip only when the segment in memory was built from this exact CSV. The saved hash
              // (kept in the remote state store) outlives a Render restart, but the data in memory
              // after a restart is the snapshot bundled at deploy time, so comparing against the
              // saved hash left segments days out of date while sync still reported "ok".
              const current = this.segments.get(def.id);
              if (current && current.sourceHash === h) {
                csvBuf = null;
                return; // unchanged tab: skip parsing
              }
              const csvStr = csvBuf.toString("utf-8");
              csvBuf = null;
              let wb = XLSX.read(csvStr, { type: "string", raw: true });
              const rows = XLSX.utils.sheet_to_json(wb.Sheets[wb.SheetNames[0]], { header: 1, raw: true });
              wb = null;
              const result = parseRows(rows, { segmentId: def.id, overrides: this.overrides });
              if (!result) {
                this.setSegmentError(def, `Tab "${tab.name}" has no data rows`);
                return;
              }
              // CSV dates are text in the sheet's locale (day first for India). If the locale ever
              // changes, many dates stop parsing: refuse the CSV result and use the Excel export instead.
              const prev = this.segments.get(def.id);
              const prevUndated = prev && prev.issues ? prev.issues.unparsedDateCount : 0;
              const limit = Math.max(10, prevUndated * 2, Math.round(result.calls.length * 0.05));
              if (result.issues.unparsedDateCount > limit) {
                throw new Error(`CSV dates for "${tab.name}" did not parse (${result.issues.unparsedDateCount} rows); using the Excel export`);
              }
              const built = this.buildSegment(def, tab.name, result);
              built.sourceHash = h;
              this.segments.set(def.id, built);
              this.syncState.tabHashes[def.id] = h;
              anyTabChanged = true;
            });
            return {
              result: { id: sheet.id, name: sheet.name, status: "ok", mode: "csv", changed: anyTabChanged, bytes: totalBytes, at: new Date().toISOString() },
              xlsxChanged: null,
              csvChanged: anyTabChanged
            };
          }
        }
      } catch (e) {
        console.warn(`[Sync] Fast CSV path fallback for ${sheet.name}: ${e.message}`);
      }
    }

    // Fallback path: full .xlsx export (supports hidden tabs & private service-account sheets)
    const buf = await downloadSheetExport(sheet.sheetId);
    const nextHash = sha256(buf);
    const prevHash = fileSha256(target);
    const isChanged = !prevHash || prevHash !== nextHash;
    if (isChanged) writeFileAtomic(target, buf);
    return {
      result: { id: sheet.id, name: sheet.name, status: "ok", mode: "xlsx", changed: isChanged, bytes: buf.length, at: new Date().toISOString() },
      xlsxChanged: isChanged ? path.basename(sheet.fileName) : null,
      csvChanged: false
    };
  }

  async syncAllLiveSheets() {
    if (this.syncing && Date.now() - this.syncing.startedAt < STALE_LOCK_MS) {
      return { success: false, reason: "sync_in_progress", startedAt: new Date(this.syncing.startedAt).toISOString() };
    }
    const sheets = this.liveSheetList();
    this.syncing = { startedAt: Date.now(), done: 0, total: sheets.length };
    const startedAt = new Date().toISOString();
    try {
      const outcomes = await mapLimit(sheets, 2, async sheet => {
        try {
          return await this.syncOneSheet(sheet);
        } catch (e) {
          const reason = e.name === "TimeoutError" ? `timed out after ${SYNC_TIMEOUT_MS / 1000}s` : e.message;
          console.warn(`[Sync] ${sheet.name}: ${reason}`);
          return {
            result: { id: sheet.id, name: sheet.name, status: "error", error: reason, at: new Date().toISOString() },
            xlsxChanged: null,
            csvChanged: false
          };
        } finally {
          if (this.syncing) this.syncing.done++;
        }
      });

      const results = outcomes.map(o => o.result);
      const changedXlsx = outcomes.map(o => o.xlsxChanged).filter(Boolean);
      const anyCsvChanged = outcomes.some(o => o.csvChanged);
      const changed = results.filter(r => r.changed).map(r => r.name);

      if (changedXlsx.length) {
        this.parseFiles(changedXlsx);
      } else if (anyCsvChanged) {
        this.dataVersion++;
        this.saveCache();
      }

      const ok = results.filter(r => r.status === "ok").length;
      this.syncState.lastAttemptAt = startedAt;
      if (ok > 0) this.syncState.lastSuccessAt = new Date().toISOString();
      for (const r of results) this.syncState.sheets[r.id] = r;
      store.writeJson("sync_state.json", this.syncState);

      return { success: ok === results.length, partial: ok > 0 && ok < results.length, startedAt, syncedSheets: results, changedFiles: changed, segmentsLoaded: this.segments.size };
    } finally {
      this.syncing = null;
    }
  }

  // Sync a single sheet (or the oldest-checked sheet when sheetId is omitted / "next").
  // Used by the staggered background scheduler so Google Sheets load and RAM stay flat.
  async syncNextSheet(sheetId = null) {
    if (this.syncing && Date.now() - this.syncing.startedAt < STALE_LOCK_MS) {
      return { success: false, reason: "sync_in_progress", startedAt: new Date(this.syncing.startedAt).toISOString() };
    }
    const sheets = this.liveSheetList();
    if (!sheets.length) return { success: true, syncedSheets: [], changedFiles: [] };

    let target = null;
    if (sheetId && sheetId !== "next") {
      target = sheets.find(s => s.id === sheetId || s.fileName === sheetId);
      if (!target) throw Object.assign(new Error(`Sheet "${sheetId}" not found`), { status: 404 });
    } else {
      const checkedAt = s => {
        const at = this.syncState.sheets && this.syncState.sheets[s.id] && this.syncState.sheets[s.id].at;
        return at ? Date.parse(at) || 0 : 0;
      };
      target = [...sheets].sort((a, b) => checkedAt(a) - checkedAt(b))[0];
    }

    this.syncing = { startedAt: Date.now(), done: 0, total: 1 };
    const startedAt = new Date().toISOString();
    try {
      let outcome;
      try {
        outcome = await this.syncOneSheet(target);
      } catch (e) {
        const reason = e.name === "TimeoutError" ? `timed out after ${SYNC_TIMEOUT_MS / 1000}s` : e.message;
        console.warn(`[Sync] ${target.name}: ${reason}`);
        outcome = { result: { id: target.id, name: target.name, status: "error", error: reason, at: new Date().toISOString() }, xlsxChanged: null, csvChanged: false };
      } finally {
        if (this.syncing) this.syncing.done = 1;
      }

      if (outcome.xlsxChanged) {
        this.parseFiles([outcome.xlsxChanged]);
      } else if (outcome.csvChanged) {
        this.dataVersion++;
        this.saveCache();
      }

      this.syncState.lastAttemptAt = startedAt;
      if (outcome.result.status === "ok") this.syncState.lastSuccessAt = new Date().toISOString();
      this.syncState.sheets[target.id] = outcome.result;
      store.writeJson("sync_state.json", this.syncState);

      return {
        success: outcome.result.status === "ok",
        partial: false,
        startedAt,
        syncedSheets: [outcome.result],
        changedFiles: outcome.result.changed ? [outcome.result.name] : [],
        segmentsLoaded: this.segments.size
      };
    } finally {
      this.syncing = null;
    }
  }

  // True while a sync holds the lock (a lock older than STALE_LOCK_MS counts as abandoned)
  isSyncing() {
    return Boolean(this.syncing && Date.now() - this.syncing.startedAt < STALE_LOCK_MS);
  }

  // Waits for a running sync to finish; returns false if it is still running after timeoutMs
  async waitForSyncIdle(timeoutMs = 4 * 60 * 1000, stepMs = 3000) {
    const until = Date.now() + timeoutMs;
    while (this.isSyncing()) {
      if (Date.now() > until) return false;
      await new Promise(r => setTimeout(r, stepMs));
    }
    return true;
  }

  // Every live sheet synced successfully since this boot, so every segment holds current data.
  // After Render's free plan wakes up, segments fill in one sheet at a time; a report built
  // before that finishes would silently leave segments out.
  syncCompleteSinceBoot() {
    const notReady = this.liveSheetList().filter(s => {
      const st = this.syncState.sheets && this.syncState.sheets[s.id];
      const at = st && st.at ? Date.parse(st.at) || 0 : 0;
      return !st || st.status !== "ok" || at < BOOT_AT;
    }).map(s => s.name);
    // Sheets whose last attempt failed: their segments still hold older data
    const failed = this.liveSheetList().map(s => {
      const st = this.syncState.sheets && this.syncState.sheets[s.id];
      return st && st.status !== "ok" ? { sheet: s.name, fileName: s.fileName, error: st.error || "sync failed" } : null;
    }).filter(Boolean);
    return { ready: notReady.length === 0, notReady, failed };
  }

  // Sequential catch-up for sheets never checked or older than maxAgeMs (1 sheet at a time).
  async syncStaleSheets(maxAgeMs = 20 * 60 * 1000) {
    if (this.syncing && Date.now() - this.syncing.startedAt < STALE_LOCK_MS) {
      return { success: false, reason: "sync_in_progress" };
    }
    const now = Date.now();
    const sheets = this.liveSheetList().filter(s => {
      const st = this.syncState.sheets && this.syncState.sheets[s.id];
      const at = st && st.at ? Date.parse(st.at) || 0 : 0;
      return !at || at < BOOT_AT || (now - at) >= maxAgeMs || st.status !== "ok";
    });
    if (!sheets.length) return { success: true, skipped: true, syncedSheets: [], changedFiles: [] };

    this.syncing = { startedAt: now, done: 0, total: sheets.length };
    const startedAt = new Date().toISOString();
    const results = [];
    try {
      for (const sheet of sheets) {
        let outcome;
        try {
          outcome = await this.syncOneSheet(sheet);
        } catch (e) {
          const reason = e.name === "TimeoutError" ? `timed out after ${SYNC_TIMEOUT_MS / 1000}s` : e.message;
          console.warn(`[Sync] ${sheet.name}: ${reason}`);
          outcome = { result: { id: sheet.id, name: sheet.name, status: "error", error: reason, at: new Date().toISOString() }, xlsxChanged: null, csvChanged: false };
        }
        if (outcome.xlsxChanged) this.parseFiles([outcome.xlsxChanged]);
        else if (outcome.csvChanged) { this.dataVersion++; this.saveCache(); }
        this.syncState.sheets[sheet.id] = outcome.result;
        results.push(outcome.result);
        if (this.syncing) this.syncing.done++;
      }
      const ok = results.filter(r => r.status === "ok").length;
      this.syncState.lastAttemptAt = startedAt;
      if (ok > 0) this.syncState.lastSuccessAt = new Date().toISOString();
      store.writeJson("sync_state.json", this.syncState);
      return { success: ok === results.length, partial: ok > 0 && ok < results.length, startedAt, syncedSheets: results, changedFiles: results.filter(r => r.changed).map(r => r.name), segmentsLoaded: this.segments.size };
    } finally {
      this.syncing = null;
    }
  }

  getSyncStatus() {
    const segErrors = [...this.segments.values()].filter(s => s.error).map(s => ({ id: s.id, name: s.name, error: s.error }));
    return {
      syncing: Boolean(this.syncing),
      progress: this.syncing ? { done: this.syncing.done, total: this.syncing.total } : null,
      dataVersion: this.dataVersion,
      persistenceMode: store.persistenceMode(),
      lastAttemptAt: this.syncState.lastAttemptAt,
      lastSuccessAt: this.syncState.lastSuccessAt,
      autoSyncMinutes: Number(process.env.AUTO_SYNC_MINUTES || 30),
      privateGoogleAccess: Boolean(googleAuth.serviceAccountEmail()),
      sheets: this.liveSheetList().map(s => {
        const st = this.syncState.sheets[s.id] || {};
        return {
          id: s.id,
          name: s.name,
          url: `https://docs.google.com/spreadsheets/d/${s.sheetId}`,
          status: st.status || "never_synced",
          error: st.error || null,
          lastCheckedAt: st.at || null,
          segments: this.allSegmentDefs().filter(d => d.fileName === s.fileName).map(d => d.name)
        };
      }),
      segmentErrors: segErrors
    };
  }

  // Deletes uploads and loaded-from-link copies older than a day that no segment uses
  cleanupTempFiles(maxAgeMs = 24 * 3600 * 1000) {
    const inUse = new Set(this.customSegments.map(c => c.fileName));
    const now = Date.now();
    let removed = 0;
    const sweep = (dir, pattern) => {
      let names = [];
      try { names = fs.readdirSync(dir); } catch (e) { return; }
      for (const n of names) {
        if (!pattern.test(n) || inUse.has(n)) continue;
        const full = path.join(dir, n);
        try {
          if (now - fs.statSync(full).mtimeMs > maxAgeMs) { fs.unlinkSync(full); removed++; }
        } catch (e) { /* already gone */ }
      }
    };
    sweep(store.UPLOADS_DIR, /^upload_\d+_[0-9a-f]+\.(xlsx|xls|csv)$/i);
    sweep(DOWNLOADS_DIR, /^sheet_[A-Za-z0-9_-]+\.xlsx$/);
    sweep(DOWNLOADS_DIR, /\.tmp-\d+$/);
    if (removed) console.log(`[Cleanup] Removed ${removed} old temporary file(s).`);
    return removed;
  }

  // ----- read APIs ---------------------------------------------------------
  getSegment(id) {
    const seg = this.segments.get(id);
    if (!seg) throw Object.assign(new Error(`Segment "${id}" not found`), { status: 404 });
    return seg;
  }

  getSegmentsList() {
    // Cached until the data changes (sync, parse or transcript-error toggle)
    if (this._listCache && this._listCache.version === this.dataVersion) return this._listCache.list;
    const list = this._buildSegmentsList();
    this._listCache = { version: this.dataVersion, list };
    return list;
  }

  _buildSegmentsList() {
    return [...this.segments.values()].map(seg => {
      // Same rule as the dashboard's default view and the mobile app: transcript errors excluded,
      // so the sidebar percentage matches the segment's own numbers
      const t = confusion(seg.calls, seg.parameters.map(p => p.name), { excludeErrors: true });
      const r = rates(t);
      return {
        id: seg.id,
        name: seg.name,
        category: seg.category,
        gender: seg.gender,
        sheetUrl: seg.sheetUrl,
        sheetName: seg.sheetName,
        totalCalls: seg.calls.length,
        uniqueCalls: seg.uniqueCalls,
        parametersCount: seg.parameters.length,
        auditorsCount: seg.auditors.length,
        overallAccuracy: r.accuracy,
        overallRecall: r.recall,
        overallSpecificity: r.specificity,
        transcriptErrorsCount: seg.calls.filter(c => c.hasTranscriptError).length,
        unparsedDateCount: seg.issues ? seg.issues.unparsedDateCount : 0,
        minDate: seg.minDate,
        maxDate: seg.maxDate,
        parsedAt: seg.parsedAt,
        error: seg.error || null
      };
    });
  }

  // Compact payload for the client-side engine.
  // calls: [ id, date, auditor, aht, disagreements, hasTranscriptError, pArr ]
  // pArr per parameter: [ auto, manual, error ] with 1 = Pass, 2 = Fail, 3 = NA, 0 = blank
  getSegmentFullData(segmentId) {
    const seg = this.getSegment(segmentId);
    const code = { P: 1, F: 2, N: 3, "": 0 };
    const names = seg.parameters.map(p => p.name);
    const monthCounts = {};
    for (const c of seg.calls) if (c.date) monthCounts[c.date.slice(0, 7)] = (monthCounts[c.date.slice(0, 7)] || 0) + 1;
    const MON = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];
    const availableMonths = Object.keys(monthCounts).sort().map(ym => {
      const [y, m] = ym.split("-").map(Number);
      const last = new Date(Date.UTC(y, m, 0)).getUTCDate();
      return { key: ym, label: `${MON[m - 1]} '${String(y).slice(-2)}`, count: monthCounts[ym], startDate: `${ym}-01`, endDate: `${ym}-${String(last).padStart(2, "0")}` };
    });
    const calls = seg.calls.map(c => [
      c.id,
      c.date || "",
      c.auditor,
      c.aht,
      c.disagreements,
      c.hasTranscriptError ? 1 : 0,
      names.map(n => {
        const v = c.params[n];
        return v ? [code[v.auto], code[v.manual], v.error ? 1 : 0] : [0, 0, 0];
      })
    ]);
    return {
      segment: { id: seg.id, name: seg.name, category: seg.category, gender: seg.gender, totalCalls: seg.calls.length, uniqueCalls: seg.uniqueCalls, sheetName: seg.sheetName },
      parameters: seg.parameters,
      auditors: seg.auditors,
      availableMonths,
      issues: {
        unparsedDateCount: seg.issues.unparsedDateCount,
        unparsedDates: seg.issues.unparsedDates.slice(0, 20),
        skippedNoVerdict: seg.issues.skippedNoVerdict,
        duplicateRows: seg.issues.duplicateRows
      },
      calls
    };
  }

  getCallDetails(segmentId, callId) {
    const seg = this.getSegment(segmentId);
    const rows = seg.calls.filter(c => c.id === callId);
    if (!rows.length) throw Object.assign(new Error(`Call "${callId}" not found in segment "${segmentId}"`), { status: 404 });
    const label = { P: "pass", F: "fail", N: "na", "": "blank" };
    // A call can be split across several rows (one parameter per row); merge them for display
    const merged = {};
    for (const r of rows) Object.assign(merged, r.params);
    const first = rows[0];
    return {
      callId,
      rows: rows.map(r => r.row),
      date: first.date,
      rawDate: first.rawDate,
      auditor: first.auditor,
      aht: first.aht,
      reasoning: rows.map(r => r.reasoning).filter(Boolean).join(" | "),
      hasTranscriptError: rows.some(r => r.hasTranscriptError),
      mismatchCount: rows.reduce((s, r) => s + r.disagreements, 0),
      segmentId,
      parameters: seg.parameters.map(p => {
        const v = merged[p.name];
        return {
          id: p.id,
          name: p.name,
          auto: v ? label[v.auto] : "blank",
          manual: v ? label[v.manual] : "blank",
          transcriptError: v ? v.error : false,
          isMatch: !v || !((v.auto === "P" && v.manual === "F") || (v.auto === "F" && v.manual === "P")),
          autoRaw: v ? (v.autoRaw !== undefined ? v.autoRaw : label[v.auto]) : null,
          manualRaw: v ? (v.manualRaw !== undefined ? v.manualRaw : label[v.manual]) : null
        };
      })
    };
  }

  // ----- write APIs (admin only, enforced in index.js) ---------------------
  toggleTranscriptError(segmentId, callId, paramName = null, isError = null) {
    const seg = this.getSegment(segmentId);
    const rows = seg.calls.filter(c => c.id === callId);
    if (!rows.length) throw Object.assign(new Error(`Call "${callId}" not found`), { status: 404 });
    if (paramName && !seg.parameters.some(p => p.name === paramName)) throw new Error(`Unknown parameter "${paramName}"`);

    if (paramName) {
      const current = rows.some(r => r.params[paramName] && r.params[paramName].error);
      const next = isError === null || isError === undefined ? !current : Boolean(isError);
      this.overrides[`${segmentId}_${callId}_${paramName}`] = next;
    } else {
      const current = rows.some(r => r.hasTranscriptError);
      const next = isError === null || isError === undefined ? !current : Boolean(isError);
      this.overrides[`${segmentId}_${callId}`] = next;
      for (const r of rows) for (const name of Object.keys(r.params)) this.overrides[`${segmentId}_${callId}_${name}`] = next;
    }
    this.applyOverridesToAll();
    store.writeJson("overrides.json", this.overrides);
    this.dataVersion++;
    return { success: true, callId, paramName, hasTranscriptError: rows.some(r => r.hasTranscriptError) };
  }

  getAvailableSheets(fileName) {
    const filePath = resolveDataFile(fileName);
    if (!filePath) throw Object.assign(new Error("Unknown file"), { status: 400 });
    return listSheetNames(filePath);
  }

  async getSheetsFromUrl(url) {
    const m = String(url || "").match(/spreadsheets\/d\/([a-zA-Z0-9_-]+)/);
    if (!m) throw new Error("Invalid Google Sheets link. Use a link like https://docs.google.com/spreadsheets/d/...");
    const buf = await downloadSheetExport(m[1]);
    const fileName = `sheet_${m[1]}.xlsx`;
    writeFileAtomic(path.join(DOWNLOADS_DIR, fileName), buf);
    return { success: true, sheetId: m[1], fileName, sheets: listSheetNames(path.join(DOWNLOADS_DIR, fileName)) };
  }

  addCustomSegment({ id, name, sheetName, fileName, sheetUrl = null, category = "Custom", gender = "All" }) {
    if (!id || !name || !sheetName || !fileName) throw new Error("id, name, sheetName and fileName are required");
    if (!resolveDataFile(fileName)) throw new Error("Unknown file. Upload the workbook or load it from a Google Sheet link first.");
    const cleanId = String(id).toLowerCase().replace(/[^a-z0-9_-]/g, "-").slice(0, 60);
    if (SEGMENTS.some(s => s.id === cleanId)) throw new Error(`"${cleanId}" is a built-in segment`);
    if (sheetUrl) {
      const m = String(sheetUrl).match(/^https:\/\/docs\.google\.com\/spreadsheets\/d\/([a-zA-Z0-9_-]+)/);
      if (!m) throw new Error("sheetUrl must be a Google Sheets link");
      if (path.basename(fileName) !== `sheet_${m[1]}.xlsx`) throw new Error("Load the Google Sheet link first so the segment uses its own copy of that sheet");
    }
    if (LIVE_SHEETS.some(s => s.fileName === path.basename(fileName)) && sheetUrl) throw new Error("Built-in workbooks cannot be re-linked to another sheet");
    const meta = { id: cleanId, name: String(name).slice(0, 80), sheetName: String(sheetName), fileName: path.basename(fileName), sheetUrl, category: String(category).slice(0, 40), gender: String(gender).slice(0, 20) };

    const idx = this.customSegments.findIndex(s => s.id === cleanId);
    const prev = idx >= 0 ? this.customSegments[idx] : null;
    if (idx >= 0) this.customSegments[idx] = meta; else this.customSegments.push(meta);
    const parsed = this.parseFiles([meta.fileName]);
    const seg = this.segments.get(cleanId);
    if (!parsed || !seg || seg.error) {
      if (prev) this.customSegments[idx] = prev; else this.customSegments = this.customSegments.filter(s => s.id !== cleanId);
      throw new Error(seg && seg.error ? seg.error : `Could not parse tab "${sheetName}". It needs a Call ID column and Auto QA / Manual QA columns.`);
    }
    store.writeJson("custom_segments.json", this.customSegments);
    return { success: true, segment: { id: cleanId, name: meta.name, sheetName, totalCalls: seg.calls.length, parametersCount: seg.parameters.length } };
  }
}

const service = new CRMDataService();
module.exports = service;
module.exports.CRMDataService = CRMDataService;
module.exports._internals = { resolveDataFile, pickSheetName, isXlsxBuffer, confusion, rates, packSegment, unpackSegment, CACHE_VERSION };
