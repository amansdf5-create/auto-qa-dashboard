// Daily Vertical Accuracy Report:
//   - Computes per-segment daily confusion counts from dataService using the exact same rules
//     as Accuracy (Vertical).
//   - Ranks each segment's top 5 parameters by lowest Recall (FF > 0) and top 5 parameters by
//     lowest Specificity (FP > 0) side-by-side in a single consolidated email across all segments.
//   - Supports manual sending (from Accuracy Vertical tab), saved To / CC / BCC recipients, and
//     idempotent automated daily sending at 8:00 PM IST (20:00 Asia/Kolkata).
const express = require("express");
const store = require("./store");
const mailer = require("./mailer");

const CONFIG_FILE = "vertical_report_config.json";
const LOG_FILE = "vertical_report_log.json";

const DEFAULT_CONFIG = {
  recipients: [], // [{ name, email, type: "to" | "cc" | "bcc" }]
  schedule: {
    enabled: true,
    hourIst: 20,
    minuteIst: 0
  },
  minSideAudits: 1,
  excludeTranscriptErrors: true,
  includeZeroAuditSegments: false
};

const escHtml = s => String(s === undefined || s === null ? "" : s)
  .replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;")
  .replace(/"/g, "&quot;").replace(/'/g, "&#39;");

function istNowParts(now = new Date()) {
  const parts = new Intl.DateTimeFormat("en-CA", {
    timeZone: "Asia/Kolkata",
    year: "numeric", month: "2-digit", day: "2-digit",
    hour: "2-digit", minute: "2-digit", hour12: false
  }).formatToParts(now);
  const get = t => (parts.find(p => p.type === t) || {}).value || "00";
  const h = Number(get("hour")) % 24;
  return {
    date: `${get("year")}-${get("month")}-${get("day")}`,
    hour: h,
    minute: Number(get("minute"))
  };
}

function istToday(now = new Date()) {
  return istNowParts(now).date;
}

function prettyDate(iso) {
  if (!iso || !/^\d{4}-\d{2}-\d{2}$/.test(iso)) return String(iso || "");
  const [y, m, d] = iso.split("-").map(Number);
  const months = ["January", "February", "March", "April", "May", "June", "July", "August", "September", "October", "November", "December"];
  return `${d} ${months[m - 1]} ${y}`;
}

function validateRecipients(list, emailRe = mailer.EMAIL_RE) {
  if (!Array.isArray(list)) throw new Error("Recipients must be a list");
  if (list.length > 200) throw new Error("At most 200 recipients");
  const seen = new Set();
  return list.map((r, i) => {
    const email = String(r && r.email || "").trim().toLowerCase().slice(0, 200);
    const name = String(r && r.name || "").trim().slice(0, 80) || email.split("@")[0];
    const rawType = String(r && r.type || "to").trim().toLowerCase();
    const type = rawType === "cc" ? "cc" : rawType === "bcc" ? "bcc" : "to";
    if (!emailRe.test(email)) throw new Error(`Row ${i + 1}: "${email}" is not a valid email`);
    if (seen.has(email)) throw new Error(`Row ${i + 1}: ${email} is listed twice`);
    seen.add(email);
    return { name, email, type };
  });
}

function validateConfig(input, current = null) {
  const base = current || DEFAULT_CONFIG;
  const b = input && typeof input === "object" ? input : {};
  const recipients = b.recipients !== undefined ? validateRecipients(b.recipients) : validateRecipients(base.recipients || []);
  const schIn = b.schedule && typeof b.schedule === "object" ? b.schedule : {};
  const baseSch = base.schedule || DEFAULT_CONFIG.schedule;
  const hourIst = Math.min(23, Math.max(0, Math.round(Number(schIn.hourIst !== undefined ? schIn.hourIst : baseSch.hourIst))));
  const minuteIst = Math.min(59, Math.max(0, Math.round(Number(schIn.minuteIst !== undefined ? schIn.minuteIst : baseSch.minuteIst))));
  const minSideAudits = Math.min(1000, Math.max(1, Math.round(Number(b.minSideAudits !== undefined ? b.minSideAudits : base.minSideAudits) || 1)));

  return {
    recipients,
    schedule: {
      enabled: schIn.enabled !== undefined ? Boolean(schIn.enabled) : Boolean(baseSch.enabled),
      hourIst: Number.isFinite(hourIst) ? hourIst : 20,
      minuteIst: Number.isFinite(minuteIst) ? minuteIst : 0
    },
    minSideAudits,
    excludeTranscriptErrors: b.excludeTranscriptErrors !== undefined ? Boolean(b.excludeTranscriptErrors) : Boolean(base.excludeTranscriptErrors),
    includeZeroAuditSegments: b.includeZeroAuditSegments !== undefined ? Boolean(b.includeZeroAuditSegments) : Boolean(base.includeZeroAuditSegments)
  };
}

function getConfig() {
  const saved = store.readJson(CONFIG_FILE, null);
  try {
    return validateConfig(saved || {}, DEFAULT_CONFIG);
  } catch {
    return { ...DEFAULT_CONFIG, schedule: { ...DEFAULT_CONFIG.schedule }, recipients: [] };
  }
}

function saveConfig(input) {
  const cur = getConfig();
  const next = validateConfig(input, cur);
  store.writeJson(CONFIG_FILE, next);
  return next;
}

function splitRecipients(list) {
  const clean = validateRecipients(list || []);
  return {
    to: clean.filter(r => r.type === "to").map(({ name, email }) => ({ name, email })),
    cc: clean.filter(r => r.type === "cc").map(({ name, email }) => ({ name, email })),
    bcc: clean.filter(r => r.type === "bcc").map(({ name, email }) => ({ name, email }))
  };
}

function readLog() {
  const log = store.readJson(LOG_FILE, []);
  return Array.isArray(log) ? log : [];
}

function appendLog(entry) {
  const log = readLog().concat([entry]).slice(-500);
  store.writeJson(LOG_FILE, log);
  return log;
}

function alreadySentAutomated(date) {
  return readLog().some(l => l.mode === "scheduled" && l.date === date && l.status === "sent");
}

// A failed scheduled send is retried at most every 10 minutes (the backup timer ticks every minute)
const MAX_WAITS = 2;

// Marks segments whose sheet failed its last sync, so the email says the data is old
// instead of "No audits recorded" (the server falls back to the snapshot bundled at deploy time).
function attachDataWarnings(report, dataService, warnings) {
  const list = warnings || (dataService.syncCompleteSinceBoot ? dataService.syncCompleteSinceBoot().failed || [] : []);
  report.dataWarnings = list;
  if (!list.length) return report;
  const badFiles = new Set(list.map(w => w.fileName));
  const defs = dataService.allSegmentDefs ? dataService.allSegmentDefs() : [];
  for (const seg of report.segments) {
    const def = defs.find(d => d.id === seg.id);
    if (def && badFiles.has(def.fileName)) seg.stale = true;
  }
  return report;
}

function recentScheduledFailure(date, withinMs = 10 * 60 * 1000) {
  const now = Date.now();
  return readLog().some(l => l.mode === "scheduled" && l.date === date && l.status === "failed" && now - Date.parse(l.at) < withinMs);
}

function availableDates(dataService) {
  const map = new Map(); // date -> { calls, segs: Set }
  for (const seg of dataService.segments.values()) {
    for (const c of seg.calls) {
      if (!c.date) continue;
      let e = map.get(c.date);
      if (!e) { e = { calls: 0, segs: new Set() }; map.set(c.date, e); }
      e.calls++;
      e.segs.add(seg.id);
    }
  }
  return [...map.entries()]
    .sort((a, b) => (a[0] < b[0] ? 1 : -1))
    .slice(0, 60)
    .map(([date, info]) => ({ date, calls: info.calls, segments: info.segs.size }));
}

const pct = (n, d) => (d > 0 ? Math.round((n / d) * 1000) / 10 : null);

function computeVerticalReport(dataService, { date = "", minSideAudits = 1, excludeTranscriptErrors = true, includeZeroAuditSegments = false } = {}) {
  const targetDate = date && /^\d{4}-\d{2}-\d{2}$/.test(date) ? date : istToday();
  const minFloor = Math.min(1000, Math.max(1, Math.round(Number(minSideAudits) || 1)));
  const exclErr = Boolean(excludeTranscriptErrors);

  const segmentResults = [];
  let totalCalls = 0;
  let sumTp = 0, sumTf = 0, sumFf = 0, sumFp = 0;

  for (const def of dataService.allSegmentDefs()) {
    const seg = dataService.segments.get(def.id);
    if (!seg) continue;

    const dailyCalls = seg.calls.filter(c => c.date === targetDate);
    if (!dailyCalls.length && !includeZeroAuditSegments) continue;

    totalCalls += dailyCalls.length;
    let segTp = 0, segTf = 0, segFf = 0, segFp = 0;

    const paramRows = seg.parameters.map(p => {
      let tp = 0, tf = 0, ff = 0, fp = 0, tna = 0, fna = 0;
      for (const c of dailyCalls) {
        const v = c.params[p.name];
        if (!v) continue;
        if (exclErr && v.error) continue;
        const k = v.auto + v.manual;
        if (k === "PP") tp++;
        else if (k === "FF") tf++;
        else if (k === "FP") ff++;
        else if (k === "PF") fp++;
        else if (k === "NN") tna++;
        else if (k === "NP" || k === "NF" || k === "PN" || k === "FN") fna++;
      }
      segTp += tp; segTf += tf; segFf += ff; segFp += fp;
      const passSide = tp + ff;
      const failSide = tf + fp;
      return {
        name: p.name,
        tp, tf, ff, fp, tna, fna,
        passSide,
        failSide,
        recall: pct(tp, passSide),
        specificity: pct(tf, failSide),
        accuracy: pct(tp + tf, passSide + failSide)
      };
    });

    sumTp += segTp; sumTf += segTf; sumFf += segFf; sumFp += segFp;

    const lowRecall = paramRows
      .filter(r => r.passSide >= minFloor && r.ff > 0)
      .sort((a, b) => a.recall - b.recall || b.ff - a.ff || b.passSide - a.passSide || a.name.localeCompare(b.name))
      .slice(0, 5);

    const lowSpecificity = paramRows
      .filter(r => r.failSide >= minFloor && r.fp > 0)
      .sort((a, b) => a.specificity - b.specificity || b.fp - a.fp || b.failSide - a.failSide || a.name.localeCompare(b.name))
      .slice(0, 5);

    segmentResults.push({
      id: seg.id,
      name: seg.name,
      dailyCalls: dailyCalls.length,
      overallRecall: pct(segTp, segTp + segFf),
      overallSpecificity: pct(segTf, segTf + segFp),
      overallAccuracy: pct(segTp + segTf, segTp + segTf + segFf + segFp),
      lowRecall,
      lowSpecificity,
      hasFailures: lowRecall.length > 0 || lowSpecificity.length > 0
    });
  }

  return {
    date: targetDate,
    prettyDate: prettyDate(targetDate),
    minSideAudits: minFloor,
    excludeTranscriptErrors: exclErr,
    totalCalls,
    segmentsWithAudits: segmentResults.filter(s => s.dailyCalls > 0).length,
    segmentsWithFailures: segmentResults.filter(s => s.hasFailures).length,
    overallRecall: pct(sumTp, sumTp + sumFf),
    overallSpecificity: pct(sumTf, sumTf + sumFp),
    overallAccuracy: pct(sumTp + sumTf, sumTp + sumTf + sumFf + sumFp),
    segments: segmentResults
  };
}

function draftVerticalEmail(report, { senderName = "" } = {}) {
  const sign = senderName ? `Thanks,\n${senderName}` : "Thanks,\nTraya Auto QA";
  const fmtR = v => (v === null || v === undefined ? "N/A" : `${Number(v).toFixed(1)}%`);
  const subject = report.totalCalls > 0
    ? `Daily Vertical Accuracy Report: ${report.prettyDate} (${report.totalCalls} audits, ${report.segmentsWithFailures} segment${report.segmentsWithFailures === 1 ? "" : "s"} with failures)`
    : `Daily Vertical Accuracy Report: ${report.prettyDate} (0 daily audits)`;

  const textLines = [
    `Daily Vertical Accuracy Report (${report.prettyDate}, IST)`,
    `Daily Audits: ${report.totalCalls} | Overall Recall: ${fmtR(report.overallRecall)} | Overall Specificity: ${fmtR(report.overallSpecificity)} | Segments with failures: ${report.segmentsWithFailures}`,
    ""
  ];
  const warnings = report.dataWarnings || [];
  if (warnings.length) {
    textLines.push(`Data warning: these sheets could not be read, so their segments may be missing audits: ${warnings.map(w => `${w.sheet} (${w.error})`).join("; ")}`, "");
  }

  if (!report.segments.length) {
    textLines.push(`No audits were recorded on ${report.prettyDate}.`);
  } else {
    for (const seg of report.segments) {
      textLines.push(`=== ${seg.name} (${seg.dailyCalls} audits | Recall ${fmtR(seg.overallRecall)} | Spec ${fmtR(seg.overallSpecificity)}) ===`);
      textLines.push("  Top 5 Low Recall:");
      if (!seg.lowRecall.length) textLines.push("    - No Recall failures (100%)");
      else for (const r of seg.lowRecall) textLines.push(`    - ${r.name}: ${fmtR(r.recall)} (TP ${r.tp} / FF ${r.ff})`);
      textLines.push("  Top 5 Low Specificity:");
      if (!seg.lowSpecificity.length) textLines.push("    - No Specificity failures (100%)");
      else for (const r of seg.lowSpecificity) textLines.push(`    - ${r.name}: ${fmtR(r.specificity)} (TF ${r.tf} / FP ${r.fp})`);
      textLines.push("");
    }
  }
  textLines.push(sign);
  const text = textLines.join("\n");

  const th = "padding:7px 9px;border:1px solid #e2e8f0;background:#f8fafc;text-align:left;font-size:11px;color:#334155;font-weight:700;";
  const td = "padding:6px 9px;border:1px solid #e2e8f0;font-size:12px;color:#0f172a;vertical-align:top;";
  const rateColor = (v, warnAt, badAt) => (v === null ? "#64748b" : v < badAt ? "#be123c" : v < warnAt ? "#b45309" : "#047857");

  const renderSideTable = (title, rows, metricKey, countHeader, countFn, warnAt, badAt) => `
    <div style="font-size:12px;font-weight:700;color:#0f172a;margin-bottom:6px;">${escHtml(title)}</div>
    ${rows.length ? `
      <table cellpadding="0" cellspacing="0" width="100%" style="border-collapse:collapse;background:#ffffff;">
        <thead>
          <tr>
            <th style="${th}">Parameter</th>
            <th style="${th}text-align:right;width:62px;">${metricKey === "recall" ? "Recall" : "Spec"}</th>
            <th style="${th}text-align:right;width:64px;">${escHtml(countHeader)}</th>
          </tr>
        </thead>
        <tbody>
          ${rows.map(r => `
            <tr>
              <td style="${td}font-weight:600;">${escHtml(r.name)}</td>
              <td style="${td}text-align:right;font-weight:700;color:${rateColor(r[metricKey], warnAt, badAt)};white-space:nowrap;">${fmtR(r[metricKey])}</td>
              <td style="${td}text-align:right;font-family:Consolas,Menlo,monospace;font-size:11px;color:#475569;white-space:nowrap;">${escHtml(countFn(r))}</td>
            </tr>`).join("")}
        </tbody>
      </table>
    ` : `<div style="padding:10px 12px;border:1px solid #d1fae5;background:#ecfdf5;border-radius:6px;font-size:12px;color:#065f46;">No ${metricKey === "recall" ? "Recall" : "Specificity"} failures (100% on evaluated parameters)</div>`}`;

  const segBlocksHtml = report.segments.length
    ? report.segments.map(seg => `
      <div style="border:1px solid #e2e8f0;border-radius:10px;margin-bottom:16px;overflow:hidden;background:#ffffff;">
        <div style="padding:10px 14px;background:#0f172a;color:#ffffff;font-size:13px;font-weight:700;">
          ${escHtml(seg.name)}
          <span style="font-weight:400;font-size:11px;color:#cbd5e1;margin-left:8px;">
            ${seg.dailyCalls} daily audits &middot; Recall ${fmtR(seg.overallRecall)} &middot; Specificity ${fmtR(seg.overallSpecificity)}
          </span>
        </div>
        ${seg.dailyCalls === 0 ? `<div style="padding:12px 14px;font-size:12px;color:${seg.stale ? "#9a3412" : "#64748b"};">${seg.stale ? "Not updated: this segment's sheet could not be read, so audits for this day may be missing." : `No audits recorded for this segment on ${escHtml(report.prettyDate)}.`}</div>` : `
        <table cellpadding="0" cellspacing="0" width="100%" style="border-collapse:collapse;">
          <tr>
            <td width="50%" valign="top" style="padding:12px;border-right:1px solid #f1f5f9;">
              ${renderSideTable("Top 5 Low Recall", seg.lowRecall, "recall", "TP / FF", r => `${r.tp} / ${r.ff}`, 90, 75)}
            </td>
            <td width="50%" valign="top" style="padding:12px;">
              ${renderSideTable("Top 5 Low Specificity", seg.lowSpecificity, "specificity", "TF / FP", r => `${r.tf} / ${r.fp}`, 80, 65)}
            </td>
          </tr>
        </table>`}
      </div>`).join("")
    : `<div style="padding:16px;border:1px solid #e2e8f0;border-radius:10px;background:#f8fafc;color:#475569;font-size:13px;">No segment audits were found for ${escHtml(report.prettyDate)}.</div>`;

  const html = `<!DOCTYPE html><html><body style="margin:0;padding:18px;font-family:Arial,Helvetica,sans-serif;color:#0f172a;background:#f8fafc;font-size:13px;line-height:1.45;">
  <div style="max-width:920px;margin:0 auto;">
    <div style="background:#ffffff;border:1px solid #e2e8f0;border-radius:10px;padding:16px 18px;margin-bottom:16px;">
      <div style="font-size:16px;font-weight:700;color:#0f172a;">Daily Vertical Accuracy Report: ${escHtml(report.prettyDate)}</div>
      <div style="font-size:12px;color:#475569;margin-top:4px;">
        <strong>${report.totalCalls}</strong> daily audits across <strong>${report.segmentsWithAudits}</strong> segment(s) &middot;
        Overall Recall: <strong>${fmtR(report.overallRecall)}</strong> &middot;
        Overall Specificity: <strong>${fmtR(report.overallSpecificity)}</strong> &middot;
        Segments with failures: <strong>${report.segmentsWithFailures}</strong>
      </div>
      <div style="font-size:11px;color:#64748b;margin-top:4px;">Top 5 parameters by lowest Recall and lowest Specificity per segment (minimum ${report.minSideAudits} side audit${report.minSideAudits === 1 ? "" : "s"}; transcript errors ${report.excludeTranscriptErrors ? "excluded" : "included"}).</div>
    </div>
    ${(report.dataWarnings || []).length ? `<div style="background:#fff7ed;border:1px solid #fdba74;border-radius:10px;padding:12px 16px;margin-bottom:16px;font-size:12px;color:#9a3412;"><strong>Data warning:</strong> these sheets could not be read, so their segments may be missing audits: ${report.dataWarnings.map(w => `${escHtml(w.sheet)} (${escHtml(w.error)})`).join("; ")}.</div>` : ""}
    ${segBlocksHtml}
    <p style="font-size:12px;color:#334155;white-space:pre-line;">${escHtml(sign)}</p>
  </div>
</body></html>`;

  return { subject, text, html };
}

let scheduledInFlight = null;

async function sendVerticalReport({ dataService, date = "", recipientsOverride = null, minSideAudits = null, excludeTranscriptErrors = null, includeZeroAuditSegments = null, mode = "manual", by = "admin", dataWarnings = null }) {
  const cfg = getConfig();
  const st = mailer.status();
  if (!st.ready) {
    throw Object.assign(new Error("Email sending is not set up on the server yet (connect Gmail or configure credentials)."), { status: 400 });
  }
  const recList = recipientsOverride !== null ? validateRecipients(recipientsOverride) : cfg.recipients;
  if (!recList.length) {
    throw Object.assign(new Error("Add at least one recipient (To, CC, or BCC) before sending."), { status: 400 });
  }
  const { to, cc, bcc } = splitRecipients(recList);

  const report = computeVerticalReport(dataService, {
    date: date || istToday(),
    minSideAudits: minSideAudits !== null && minSideAudits !== undefined ? minSideAudits : cfg.minSideAudits,
    excludeTranscriptErrors: excludeTranscriptErrors !== null && excludeTranscriptErrors !== undefined ? excludeTranscriptErrors : cfg.excludeTranscriptErrors,
    includeZeroAuditSegments: includeZeroAuditSegments !== null && includeZeroAuditSegments !== undefined ? includeZeroAuditSegments : cfg.includeZeroAuditSegments
  });

  const senderName = (process.env.MAIL_SIGNATURE || process.env.MAIL_FROM_NAME || "").trim();
  attachDataWarnings(report, dataService, dataWarnings);
  const draft = draftVerticalEmail(report, { senderName });
  const t0 = Date.now();
  try {
    const sent = await mailer.send({ to, cc, bcc, subject: draft.subject, text: draft.text, html: draft.html });
    const entry = {
      at: new Date().toISOString(),
      by,
      mode,
      date: report.date,
      totalCalls: report.totalCalls,
      segmentsWithFailures: report.segmentsWithFailures,
      to: to.map(r => r.email).join(", "),
      cc: cc.map(r => r.email).join(", "),
      bccCount: bcc.length,
      status: "sent",
      messageId: sent.id || null,
      ms: Date.now() - t0
    };
    appendLog(entry);
    return { ok: true, ...entry, subject: draft.subject };
  } catch (err) {
    const entry = {
      at: new Date().toISOString(),
      by,
      mode,
      date: report.date,
      totalCalls: report.totalCalls,
      segmentsWithFailures: report.segmentsWithFailures,
      to: to.map(r => r.email).join(", "),
      cc: cc.map(r => r.email).join(", "),
      bccCount: bcc.length,
      status: "failed",
      error: err.message,
      ms: Date.now() - t0
    };
    appendLog(entry);
    throw Object.assign(new Error(err.message), { status: 502 });
  }
}

async function runScheduledReport({ dataService, syncBeforeSend = true, force = false } = {}) {
  if (scheduledInFlight) return scheduledInFlight;
  scheduledInFlight = (async () => {
    const cfg = getConfig();
    const today = istToday();
    if (!force && !cfg.schedule.enabled) return { ok: true, skipped: true, reason: "schedule_disabled", date: today };
    if (!force && alreadySentAutomated(today)) return { ok: true, skipped: true, reason: "already_sent_today", date: today };
    if (!force && recentScheduledFailure(today)) return { ok: true, skipped: true, reason: "recent_failure_retry_later", date: today };
    if (!cfg.recipients.length) return { ok: true, skipped: true, reason: "no_recipients", date: today };
    if (!mailer.status().ready) return { ok: true, skipped: true, reason: "mailer_not_ready", date: today };

    let readiness = { ready: true, notReady: [], failed: [] };
    if (syncBeforeSend) {
      // A sync already running (the boot catch-up after Render wakes, or the scheduled sync job)
      // used to make this call return at once, and the report went out with only the sheets
      // loaded so far. Wait for it, then sync whatever is still stale.
      try {
        await dataService.waitForSyncIdle(4 * 60 * 1000);
        const r = await dataService.syncStaleSheets(10 * 60 * 1000);
        if (r && r.reason === "sync_in_progress") {
          await dataService.waitForSyncIdle(2 * 60 * 1000);
          await dataService.syncStaleSheets(10 * 60 * 1000);
        }
      } catch (e) {
        console.warn("[VerticalReport] Pre-send sync warning:", e.message);
      }
      readiness = dataService.syncCompleteSinceBoot ? dataService.syncCompleteSinceBoot() : readiness;
      // Hold the email for a couple of retries while sheets catch up. A sheet that keeps failing
      // must never block the report: after MAX_WAITS the email goes out with a warning naming it.
      const waits = readLog().filter(l => l.mode === "scheduled" && l.date === today && l.status === "waiting").length;
      if (!readiness.ready && !force && waits < MAX_WAITS) {
        const error = `Waiting: sheets not synced yet (${readiness.notReady.join(", ")}). Retry ${waits + 1} of ${MAX_WAITS}.`;
        appendLog({ at: new Date().toISOString(), date: today, mode: "scheduled", by: "scheduler", status: "waiting", error });
        console.warn(`[VerticalReport] ${error}`);
        throw Object.assign(new Error(error), { status: 503 });
      }
    }
    if (!force && alreadySentAutomated(today)) return { ok: true, skipped: true, reason: "already_sent_today", date: today };
    return sendVerticalReport({ dataService, date: today, mode: "scheduled", by: "scheduler", dataWarnings: readiness.failed || [] });
  })();
  try {
    return await scheduledInFlight;
  } finally {
    scheduledInFlight = null;
  }
}

function createVerticalReportRouter({ dataService, requireAdmin, requireSyncAccess }) {
  const router = express.Router();

  router.get("/config", requireAdmin, (req, res) => {
    const cfg = getConfig();
    const dates = availableDates(dataService);
    res.json({
      config: cfg,
      dates,
      todayIst: istToday(),
      mail: mailer.status(),
      persistent: store.PERSISTENT,
      persistenceMode: store.persistenceMode(),
      alreadySentToday: alreadySentAutomated(istToday()),
      log: readLog().slice(-50).reverse()
    });
  });

  router.post("/config", requireAdmin, (req, res) => {
    try {
      const config = saveConfig(req.body || {});
      res.json({ ok: true, config, persistent: store.PERSISTENT });
    } catch (err) {
      res.status(400).json({ error: err.message });
    }
  });

  router.post("/preview", requireAdmin, (req, res) => {
    try {
      const cfg = getConfig();
      const b = req.body || {};
      const report = computeVerticalReport(dataService, {
        date: b.date ? String(b.date) : istToday(),
        minSideAudits: b.minSideAudits !== undefined ? b.minSideAudits : cfg.minSideAudits,
        excludeTranscriptErrors: b.excludeTranscriptErrors !== undefined ? b.excludeTranscriptErrors : cfg.excludeTranscriptErrors,
        includeZeroAuditSegments: b.includeZeroAuditSegments !== undefined ? b.includeZeroAuditSegments : cfg.includeZeroAuditSegments
      });
      attachDataWarnings(report, dataService);
      const senderName = (process.env.MAIL_SIGNATURE || process.env.MAIL_FROM_NAME || "").trim();
      const draft = draftVerticalEmail(report, { senderName });
      res.json({ report, subject: draft.subject, text: draft.text, html: draft.html, mail: mailer.status() });
    } catch (err) {
      res.status(400).json({ error: err.message });
    }
  });

  router.post("/send", requireAdmin, async (req, res) => {
    try {
      const b = req.body || {};
      const result = await sendVerticalReport({
        dataService,
        date: b.date ? String(b.date) : istToday(),
        recipientsOverride: b.recipients !== undefined ? b.recipients : null,
        minSideAudits: b.minSideAudits,
        excludeTranscriptErrors: b.excludeTranscriptErrors,
        includeZeroAuditSegments: b.includeZeroAuditSegments,
        mode: "manual",
        by: req.session ? req.session.r : "admin"
      });
      res.json(result);
    } catch (err) {
      res.status(err.status || 400).json({ error: err.message });
    }
  });

  router.post("/scheduled", requireSyncAccess, async (req, res) => {
    try {
      const force = Boolean(req.query.force === "1" || (req.body && req.body.force));
      const syncBeforeSend = req.query.sync !== "0" && !(req.body && req.body.sync === false);
      const r = await runScheduledReport({ dataService, syncBeforeSend, force });
      res.json(r);
    } catch (err) {
      res.status(err.status || 500).json({ error: err.message });
    }
  });

  router.get("/log", requireAdmin, (req, res) => {
    res.json({ log: readLog().slice(-100).reverse() });
  });

  return router;
}

module.exports = {
  DEFAULT_CONFIG,
  istNowParts,
  istToday,
  prettyDate,
  validateRecipients,
  validateConfig,
  getConfig,
  saveConfig,
  splitRecipients,
  availableDates,
  computeVerticalReport,
  draftVerticalEmail,
  sendVerticalReport,
  runScheduledReport,
  alreadySentAutomated,
  readLog,
  createVerticalReportRouter
};
