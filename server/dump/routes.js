// Dump analyser API.
//
//   POST   /api/dump/upload?name=<file name>[&sheet=<tab>][&sep=<sub-parameter separator>]
//          body: the raw file (Content-Type: application/octet-stream). CSV, TSV, XLSX or XLS.
//   GET    /api/dump/:id/summary?source=&from=&to=&agent=&template=&groupBy=day|week|month|agent|auditor|template
//   GET    /api/dump/:id/export.csv?(same filters)
//   DELETE /api/dump/:id
//
// Privacy: the uploaded file is parsed in memory and never written to disk. Each analysis is
// kept in memory for DUMP_TTL_MINUTES, is visible only to the session that uploaded it, and is
// dropped on delete, on logout of that session (expiry) or when the server restarts.
// Timings are returned in the Server-Timing header (parse, analyze, summarize).
const express = require("express");
const crypto = require("crypto");
const path = require("path");
const XLSX = require("xlsx");
const { parseCsv } = require("./csv");
const engine = require("./engine");

// Render free plan runs with a 260 MB heap. Peak heap while analysing is about 3 MB per MB of file
// for the Auto QA export, 9 MB for short-cell files and 12 MB for JSON-output files, so uploads are
// capped at 20 MB and stored analyses at DUMP_MEMORY_MB in total.
const MAX_UPLOAD_MB = Number(process.env.DUMP_MAX_MB || 20);
const MEMORY_BUDGET = Number(process.env.DUMP_MEMORY_MB || 60) * 1048576;
const TTL_MS = Number(process.env.DUMP_TTL_MINUTES || 60) * 60 * 1000;
const MAX_ANALYSES = Number(process.env.DUMP_MAX_ANALYSES || 6);
const MAX_PER_SESSION = 2;

// ---------------------------------------------------------------------------
// In-memory store (LRU by last use, TTL)
// ---------------------------------------------------------------------------
const store = new Map(); // id -> { owner, analysis, fileName, sheet, createdAt, usedAt }
function bytesOf(a) {
  let n = a.verdicts.reduce((s, v) => s + v.byteLength, 0) + a.calls.id.length * 120; // typed arrays + call labels
  if (a.extras) n += a.extras.subCounts.byteLength + a.extras.scores.byteLength + a.extras.qaScores.byteLength + a.extras.critical.byteLength;
  return n;
}
function sweep() {
  const now = Date.now();
  for (const [id, e] of store) if (now - e.usedAt > TTL_MS) store.delete(id);
  const total = () => [...store.values()].reduce((s, e) => s + e.bytes, 0);
  while (store.size > MAX_ANALYSES || (store.size > 1 && total() > MEMORY_BUDGET)) {
    const oldest = [...store.entries()].sort((a, b) => a[1].usedAt - b[1].usedAt)[0];
    store.delete(oldest[0]);
  }
}
setInterval(sweep, 5 * 60 * 1000).unref();

function ownerOf(req) {
  // Session nonce from the signed login cookie; analyses are private to the session that made them
  return req.session && req.session.n ? `${req.session.r}:${req.session.n}` : "anonymous";
}

function getOwned(req) {
  const e = store.get(String(req.params.id));
  if (!e || e.owner !== ownerOf(req)) throw Object.assign(new Error("Analysis not found or expired. Upload the file again."), { status: 404 });
  e.usedAt = Date.now();
  return e;
}

// ---------------------------------------------------------------------------
// File reading (in memory)
// ---------------------------------------------------------------------------
function looksLikeZip(buf) { return buf.length > 4 && buf[0] === 0x50 && buf[1] === 0x4b; }
function looksLikeOle(buf) { return buf.length > 8 && buf[0] === 0xd0 && buf[1] === 0xcf && buf[2] === 0x11 && buf[3] === 0xe0; }

function readUpload(buf, fileName, wantedSheet) {
  const ext = path.extname(fileName || "").toLowerCase();
  if (looksLikeZip(buf) || looksLikeOle(buf) || ext === ".xlsx" || ext === ".xls") {
    if (!looksLikeZip(buf) && !looksLikeOle(buf)) throw Object.assign(new Error("This is not a valid Excel file"), { status: 400 });
    // Read the tab list first (cheap), then only the chosen tab
    const names = XLSX.read(buf, { type: "buffer", bookSheets: true }).SheetNames;
    const sheet = wantedSheet && names.includes(wantedSheet) ? wantedSheet : names[0];
    let wb = XLSX.read(buf, { type: "buffer", sheets: [sheet], cellFormula: false, cellHTML: false, cellStyles: false, sheetStubs: false, dense: true });
    const rows = XLSX.utils.sheet_to_json(wb.Sheets[sheet], { header: 1, raw: true, defval: "" });
    wb = null;
    return { rows, sheet, sheets: names, format: "excel" };
  }
  if (buf.includes(0)) throw Object.assign(new Error("Unsupported file. Upload a .csv, .tsv, .xlsx or .xls file."), { status: 400 });
  return { rows: parseCsv(buf), sheet: null, sheets: [], format: "csv" };
}

function cleanQuery(q) {
  const date = v => (typeof v === "string" && /^\d{4}-\d{2}-\d{2}$/.test(v) ? v : null);
  const groupBy = ["day", "week", "month", "agent", "auditor", "template"].includes(q.groupBy) ? q.groupBy : null;
  const text = v => (typeof v === "string" && v.length <= 200 ? v : null);
  return { source: text(q.source), from: date(q.from), to: date(q.to), agent: text(q.agent), template: text(q.template), groupBy };
}

function timing(res, parts) {
  res.setHeader("Server-Timing", Object.entries(parts).map(([k, v]) => `${k};dur=${Math.round(v)}`).join(", "));
}

// ---------------------------------------------------------------------------
function createDumpRouter({ requireViewer }) {
  const router = express.Router();
  const raw = express.raw({ type: "application/octet-stream", limit: `${MAX_UPLOAD_MB}mb` });

  router.post("/upload", requireViewer, raw, (req, res) => {
    const t0 = process.hrtime.bigint();
    try {
      const buf = req.body;
      if (!Buffer.isBuffer(buf) || !buf.length) throw Object.assign(new Error("Empty upload. Send the file as application/octet-stream."), { status: 400 });
      const fileName = path.basename(String(req.query.name || "dump.csv")).slice(0, 200);
      const owner = ownerOf(req);
      sweep();
      const mine = [...store.entries()].filter(([, e]) => e.owner === owner).sort((a, b) => a[1].usedAt - b[1].usedAt);
      while (mine.length >= MAX_PER_SESSION) store.delete(mine.shift()[0]); // keep each session to 2 analyses

      const read = readUpload(buf, fileName, req.query.sheet ? String(req.query.sheet) : null);
      const t1 = process.hrtime.bigint();
      const analysis = engine.analyzeRows(read.rows, { subSeparator: typeof req.query.sep === "string" && req.query.sep.length <= 5 ? req.query.sep : null });
      const t2 = process.hrtime.bigint();
      const summary = engine.summarize(analysis, {});
      const t3 = process.hrtime.bigint();

      const id = crypto.randomBytes(12).toString("base64url");
      store.set(id, { owner, analysis, fileName, sheet: read.sheet, createdAt: Date.now(), usedAt: Date.now(), bytes: bytesOf(analysis) });
      sweep();
      const ms = (a, b) => Number(b - a) / 1e6;
      timing(res, { parse: ms(t0, t1), analyze: ms(t1, t2), summarize: ms(t2, t3) });
      res.json({
        id,
        file: { name: fileName, bytes: buf.length, format: read.format, sheet: read.sheet, sheets: read.sheets },
        meta: analysis.meta,
        layout: analysis.layout,
        sources: analysis.sources,
        facets: engine.facets(analysis),
        summary,
        timings: { parseMs: ms(t0, t1), analyzeMs: ms(t1, t2), summarizeMs: ms(t2, t3) },
        expiresInMinutes: TTL_MS / 60000
      });
    } catch (e) {
      res.status(e.status || 400).json({ error: e.message });
    }
  });

  router.get("/:id/summary", requireViewer, (req, res) => {
    try {
      const e = getOwned(req);
      const t0 = process.hrtime.bigint();
      const summary = engine.summarize(e.analysis, cleanQuery(req.query));
      timing(res, { summarize: Number(process.hrtime.bigint() - t0) / 1e6 });
      res.json(summary);
    } catch (err) {
      res.status(err.status || 400).json({ error: err.message });
    }
  });

  router.get("/:id/export.csv", requireViewer, (req, res) => {
    try {
      const e = getOwned(req);
      const csv = engine.toCsv(engine.summarize(e.analysis, cleanQuery(req.query)));
      const base = e.fileName.replace(/\.[^.]+$/, "").replace(/[^\w.-]+/g, "_").slice(0, 80) || "dump";
      res.setHeader("Content-Type", "text/csv; charset=utf-8");
      res.setHeader("Content-Disposition", `attachment; filename="${base}_parameter_summary.csv"`);
      res.end("﻿" + csv);
    } catch (err) {
      res.status(err.status || 400).json({ error: err.message });
    }
  });

  router.delete("/:id", requireViewer, (req, res) => {
    try {
      getOwned(req);
      store.delete(String(req.params.id));
      res.json({ ok: true });
    } catch (err) {
      res.status(err.status || 400).json({ error: err.message });
    }
  });

  return router;
}

module.exports = { createDumpRouter, _internals: { store, readUpload, cleanQuery } };
