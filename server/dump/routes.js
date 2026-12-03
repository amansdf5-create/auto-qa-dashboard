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
const review = require("./review");
const mailer = require("../mailer");
const gmailOAuth = require("../gmailOAuth");
const appStore = require("../store");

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
function createDumpRouter({ requireViewer, requireAdmin }) {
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

  if (requireAdmin) addReviewRoutes(router, { requireAdmin });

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

// ---------------------------------------------------------------------------
// Daily fail review emails (admin only)
//   GET  /api/dump/:id/review/days                 days in the file with call counts
//   POST /api/dump/:id/review/preview              { date, topN, minEvaluated, dueBy } -> drafted emails
//   POST /api/review/send                          { previewId, force } -> sends exactly the previewed emails
//   GET  /api/review/recipients | POST same         QA list (name, email, segments)
//   GET  /api/review/log                           last 200 sends
//   GET  /api/review/mail-status                   which transport is set up
// ---------------------------------------------------------------------------
const previews = new Map(); // previewId -> { owner, emails, date, createdAt }
const PREVIEW_TTL_MS = 30 * 60 * 1000;
function sweepPreviews() {
  const now = Date.now();
  for (const [k, v] of previews) if (now - v.createdAt > PREVIEW_TTL_MS) previews.delete(k);
}

const toPreviewEmail = m => ({
  to: m.to, segment: m.segment, segmentCode: m.segmentCode, date: m.date,
  calls: m.rows.length, subject: m.subject, text: m.text, html: m.html,
  topParameters: m.topParameters, perQa: m.perQa, groups: review.groupRows(m),
  draftFields: m.draftFields, custom: m.custom || null, sent: Boolean(m.sent)
});

function addReviewRoutes(router, { requireAdmin }) {
  router.get("/:id/review/days", requireAdmin, (req, res) => {
    try {
      const a = getOwned(req).analysis;
      res.json({ days: review.availableDays(a), segments: review.availableSegments(a) });
    } catch (err) {
      res.status(err.status || 400).json({ error: err.message });
    }
  });

  router.post("/:id/review/preview", requireAdmin, (req, res) => {
    const t0 = process.hrtime.bigint();
    try {
      const e = getOwned(req);
      const b = req.body || {};
      const dueBy = String(b.dueBy || "end of day tomorrow").replace(/[\r\n<>]/g, " ").slice(0, 60);
      const segment = b.segment ? String(b.segment).slice(0, 120) : "";
      const result = review.computeReview(e.analysis, { date: String(b.date || ""), topN: b.topN, minEvaluated: b.minEvaluated, segment });
      const senderName = (process.env.MAIL_SIGNATURE || process.env.MAIL_FROM_NAME || "").trim();
      const explicitTpl = b.template ? review.validateEmailTemplate(b.template) : null;
      const bundle = review.getTemplateBundle();
      const drafted = result.emails.map(m => {
        const segTpl = explicitTpl || review.getEmailTemplate(m.segmentCode || m.segment);
        return { ...m, ...review.draftEmail(m, { senderName, dueBy, template: segTpl }), sent: false };
      });
      sweepPreviews();
      const previewId = crypto.randomBytes(12).toString("base64url");
      previews.set(previewId, { owner: ownerOf(req), emails: drafted, date: result.date, senderName, dueBy, template: explicitTpl || bundle.default, explicitTemplate: Boolean(explicitTpl), createdAt: Date.now() });
      const already = result.segments.map(sg => ({ segment: sg.label, code: sg.code, sends: review.alreadySent(sg.code, result.date).length }));
      timing(res, { review: Number(process.hrtime.bigint() - t0) / 1e6 });
      res.json({
        previewId,
        date: result.date,
        segment,
        topN: result.topN,
        minEvaluated: result.minEvaluated,
        segments: result.segments,
        warnings: result.warnings,
        alreadySent: already.filter(a => a.sends > 0),
        template: explicitTpl || bundle.default,
        templateBundle: bundle,
        templateSource: review.templateSource(),
        persistent: appStore.PERSISTENT,
        mail: mailer.status(),
        emails: drafted.map(toPreviewEmail)
      });
    } catch (err) {
      res.status(err.status || 400).json({ error: err.message });
    }
  });
}

const escPage = v => String(v === undefined || v === null ? "" : v).replace(/[&<>"']/g, c => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));

function createReviewRouter({ requireAdmin }) {
  const router = express.Router();

  router.get("/mail-status", requireAdmin, (req, res) => res.json({ ...mailer.status(), redirectUri: gmailOAuth.redirectUri(req), persistent: appStore.PERSISTENT, persistenceMode: appStore.persistenceMode() }));

  // Gmail sign-in (OAuth). Start needs an admin session; the callback comes back from Google as a
  // cross-site navigation (the SameSite=Strict session cookie is not sent), so it is authorised by
  // the single-use, 10 minute state created at start instead.
  router.get("/oauth/start", requireAdmin, (req, res) => {
    try { res.redirect(gmailOAuth.startUrl(req, (req.session && req.session.r) || "admin")); }
    catch (err) { res.status(err.status || 400).type("text/plain").send(err.message); }
  });
  router.get("/oauth/callback", async (req, res) => {
    const page = (title, body) => res.type("html").send(`<!DOCTYPE html><html><head><meta charset="utf-8"><title>${escPage(title)}</title></head><body style="font-family:Arial,sans-serif;max-width:640px;margin:48px auto;color:#101828;line-height:1.5"><h2>${escPage(title)}</h2>${body}<p><a href="/">Back to the dashboard</a></p></body></html>`);
    try {
      const r = await gmailOAuth.handleCallback({ code: String(req.query.code || ""), state: String(req.query.state || ""), error: req.query.error ? String(req.query.error) : null });
      page("Gmail connected", `<p>Emails will be sent from <strong>${escPage(r.email)}</strong>. You can close this tab.</p>` + (r.persistent ? "" :
        `<p>This server has no persistent disk, so the connection is lost when it restarts. To keep it, add this value as the <code>GMAIL_TOKEN_ENC</code> setting on Render. It is encrypted with the server's SESSION_SECRET and is useless anywhere else.</p><textarea readonly rows="5" style="width:100%;font-family:monospace;font-size:12px">${escPage(r.enc)}</textarea>`));
    } catch (err) {
      res.status(err.status || 400);
      page("Gmail not connected", `<p>${escPage(err.message)}</p>`);
    }
  });
  router.post("/oauth/disconnect", requireAdmin, (req, res) => { gmailOAuth.disconnect(); res.json(mailer.status()); });

  router.get("/recipients", requireAdmin, (req, res) => res.json({ recipients: review.getRecipients(), source: review.recipientsSource(), persistent: appStore.PERSISTENT, persistenceMode: appStore.persistenceMode() }));
  router.post("/recipients", requireAdmin, (req, res) => {
    try {
      res.json({ recipients: review.saveRecipients((req.body || {}).recipients, mailer.EMAIL_RE), source: review.recipientsSource(), persistent: appStore.PERSISTENT, persistenceMode: appStore.persistenceMode() });
    } catch (err) {
      res.status(400).json({ error: err.message });
    }
  });

  router.get("/template", requireAdmin, (req, res) => {
    const bundle = review.getTemplateBundle();
    const scope = String(req.query.scope || "all");
    res.json({
      template: review.getEmailTemplate(scope),
      bundle,
      defaults: review.DEFAULT_EMAIL_TEMPLATE,
      variables: review.TEMPLATE_VARIABLES,
      source: review.templateSource(),
      persistent: appStore.PERSISTENT,
      persistenceMode: appStore.persistenceMode()
    });
  });
  router.post("/template", requireAdmin, (req, res) => {
    try {
      const b = req.body || {};
      const scope = b.scope ? String(b.scope) : "all";
      const bundle = review.saveEmailTemplate(b.reset ? { scope, reset: true } : { scope, template: b.template || b });
      res.json({
        template: review.getEmailTemplate(scope),
        bundle,
        defaults: review.DEFAULT_EMAIL_TEMPLATE,
        variables: review.TEMPLATE_VARIABLES,
        source: review.templateSource(),
        persistent: appStore.PERSISTENT,
        persistenceMode: appStore.persistenceMode()
      });
    } catch (err) {
      res.status(400).json({ error: err.message });
    }
  });

  router.post("/preview/:previewId/email", requireAdmin, (req, res) => {
    sweepPreviews();
    const p = previews.get(String(req.params.previewId || ""));
    if (!p || p.owner !== ownerOf(req)) return res.status(404).json({ error: "Preview expired. Click Preview again." });
    const b = req.body || {};
    const targetCode = String(b.segmentCode || "").toLowerCase();
    const idx = p.emails.findIndex(m => String(m.segmentCode || m.segment).toLowerCase() === targetCode || String(m.segment || "").toLowerCase() === targetCode);
    if (idx < 0) return res.status(404).json({ error: "Segment draft not found in this preview." });
    const m = p.emails[idx];
    const custom = b.reset ? null : {
      subject: b.subject !== undefined ? String(b.subject).slice(0, 240) : undefined,
      greeting: b.greeting !== undefined ? String(b.greeting).slice(0, 120) : undefined,
      intro: b.intro !== undefined ? String(b.intro).slice(0, 1200) : undefined,
      ask: b.ask !== undefined ? String(b.ask).slice(0, 1200) : undefined,
      note: b.note !== undefined ? String(b.note).slice(0, 800) : undefined,
      closing: b.closing !== undefined ? String(b.closing).slice(0, 240) : undefined,
      showTopParameters: b.showTopParameters,
      showQaSplit: b.showQaSplit,
      tableMode: b.tableMode
    };
    const tplForEmail = p.explicitTemplate ? p.template : review.getEmailTemplate(m.segmentCode || m.segment);
    const rendered = review.draftEmail(m, { senderName: p.senderName || "", dueBy: p.dueBy || "end of day tomorrow", template: tplForEmail, custom });
    p.emails[idx] = { ...m, ...rendered, custom };
    res.json({ email: toPreviewEmail(p.emails[idx]) });
  });

  router.get("/log", requireAdmin, (req, res) => res.json({ log: review.readLog().slice(-200).reverse() }));

  router.post("/send", requireAdmin, async (req, res) => {
    try {
      const { previewId, force, segmentCodes, segmentCode } = req.body || {};
      sweepPreviews();
      const p = previews.get(String(previewId || ""));
      if (!p || p.owner !== ownerOf(req)) return res.status(404).json({ error: "Preview expired. Click Preview again." });
      const st = mailer.status();
      if (!st.ready) return res.status(400).json({ error: "Email sending is not set up on the server yet (connect Gmail or set MAIL_FROM + credentials).", mail: st });

      const requested = Array.isArray(segmentCodes) ? segmentCodes.map(String) : segmentCode ? [String(segmentCode)] : null;
      let candidates = p.emails;
      if (requested) {
        const reqSet = new Set(requested.map(s => s.toLowerCase()));
        candidates = p.emails.filter(m => reqSet.has(String(m.segmentCode || m.segment).toLowerCase()) || reqSet.has(String(m.segment || "").toLowerCase()));
        if (!candidates.length) return res.status(400).json({ error: "No matching segment found in this preview." });
      }
      // m.sending blocks a second request (double click, two tabs) while the first is still sending
      const busy = candidates.filter(m => m.sending);
      const targets = (force ? candidates : candidates.filter(m => !m.sent)).filter(m => !m.sending);
      if (!targets.length && busy.length) {
        return res.status(409).json({ error: "These email(s) are being sent right now. Wait for the result before sending again.", duplicates: busy.map(m => m.segmentCode) });
      }
      if (!targets.length) {
        if (!requested) previews.delete(String(previewId));
        return res.status(409).json({ error: "Selected segment email(s) were already sent from this preview. Send again only if you mean to.", duplicates: candidates.map(m => m.segmentCode) });
      }

      const dupes = [...new Set(targets.map(m => m.segmentCode))].filter(code => review.alreadySent(code, p.date).length);
      if (dupes.length && !force) {
        return res.status(409).json({ error: `Emails for ${dupes.map(review.segmentLabel).join(", ")} on ${p.date} were already sent. Send again only if you mean to.`, duplicates: dupes });
      }
      if (!requested) previews.delete(String(previewId)); // legacy whole-preview one-shot send
      for (const m of targets) m.sending = true;
      const results = new Array(targets.length);
      let cursor = 0;
      async function worker() {
        while (cursor < targets.length) {
          const i = cursor++;
          const m = targets[i];
          const t0 = Date.now();
          try {
            const r = await mailer.send({ to: m.to, subject: m.subject, text: m.text, html: m.html });
            m.sent = true;
            results[i] = { to: m.to.map(t => t.email).join(", "), segment: m.segment, segmentCode: m.segmentCode, calls: m.rows.length, status: "sent", ms: Date.now() - t0, messageId: r.id || null };
          } catch (e) {
            results[i] = { to: m.to.map(t => t.email).join(", "), segment: m.segment, segmentCode: m.segmentCode, calls: m.rows.length, status: "failed", ms: Date.now() - t0, error: e.message };
          } finally {
            m.sending = false;
          }
        }
      }
      await Promise.all(Array.from({ length: Math.min(4, targets.length) }, worker));
      const by = req.session ? req.session.r : "unknown";
      review.appendLog(results.map((r, i) => ({ at: new Date().toISOString(), by, date: p.date, segment: r.segment, segmentCode: targets[i].segmentCode, to: r.to, calls: r.calls, status: r.status, error: r.error || null, messageId: r.messageId || null })));
      const sent = results.filter(r => r.status === "sent").length;
      const remaining = p.emails.filter(m => !m.sent).length;
      res.status(sent ? 200 : 502).json({ sent, failed: results.length - sent, remaining, sentSegments: p.emails.filter(m => m.sent).map(m => m.segmentCode), results });
    } catch (err) {
      res.status(500).json({ error: err.message });
    }
  });

  return router;
}

module.exports = { createDumpRouter, createReviewRouter, _internals: { store, readUpload, cleanQuery, previews } };
