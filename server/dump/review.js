// Daily fail review: for one day of an uploaded Auto QA export, per segment (group_code):
//   1. rank parameters by Fail % that day (minimum evaluated calls), take the top N (default 5)
//   2. collect every call where any of those parameters is Fail (one row per call)
//   3. split the calls evenly among the QAs mapped to that segment
//   4. draft one email per QA with a table: Call ID | Segment | Failed parameter(s) | QA name
const { CODES } = require("./engine");
const store = require("../store");

const RECIPIENTS_FILE = "qa_recipients.json";
const TEMPLATE_FILE = "review_email_template.json";
const LOG_FILE = "review_send_log.json";

const DEFAULT_EMAIL_TEMPLATE = {
  subject: "Auto QA fails to review: {{segment}}, {{date}} ({{calls}} {{calls_word}})",
  greeting: "Hi team,",
  intro: "Please find below the {{calls}} {{segment}} {{calls_word}} from {{date}} that Auto QA marked Fail on at least one of the {{top_count}} parameters with the highest Fail % that day.",
  ask: "Each call has a QA name against it. Please pick up the calls with your name, listen to the recording, check the failed parameter(s) and confirm whether the Fail is correct. Please complete the review by {{due_by}}.",
  note: "",
  showTopParameters: true,
  topParametersLabel: "Top parameters by Fail % on {{date}}:",
  showQaSplit: true,
  qaSplitLabel: "Calls per QA:",
  tableMode: "grouped",
  colParameter: "Parameter",
  colCallIds: "Call IDs",
  colSegment: "Segment",
  colAgent: "Agent",
  colQaName: "QA name",
  closing: ""
};

// group_code -> readable segment name (O3_MALE_PROBEG -> "O3 Male")
function segmentLabel(code) {
  const c = String(code || "").toUpperCase();
  let m = c.match(/^O(\d+)\+?_?(MALE|FEMALE)/);
  if (m) return `O${m[1]} ${m[2] === "MALE" ? "Male" : "Female"}`;
  m = c.match(/^PC_?(MALE|FEMALE)/);
  if (m) return `PC ${m[1] === "MALE" ? "Male" : "Female"}`;
  m = c.match(/^PRE_?SALES_?(MALE|FEMALE)/);
  if (m) return `Presales ${m[1] === "MALE" ? "Male" : "Female"}`;
  return code ? String(code) : "Unknown segment";
}
const norm = s => String(s || "").toLowerCase().replace(/[^a-z0-9+]/g, "");

// ---------------------------------------------------------------------------
// QA recipients: [{ name, email, segments: ["O3 Male", "O3_MALE_PROBEG", ...] }]
// ---------------------------------------------------------------------------
// QA_RECIPIENTS env: one QA per line (or separated by "|"): "Name, email, Segment; Segment".
// Used when nothing has been saved from the dashboard, so the list survives restarts
// on hosts without a persistent disk (Render free plan).
function parseRecipientLines(text) {
  return String(text || "").split(/\r?\n|\|/).map(l => l.trim()).filter(Boolean).map(l => {
    const [name, email, ...rest] = l.split(l.includes("\t") ? "\t" : ",").map(x => x.trim());
    return { name, email, segments: rest.join(";") };
  });
}

function envRecipients() {
  if (!process.env.QA_RECIPIENTS) return [];
  try { return validateRecipients(parseRecipientLines(process.env.QA_RECIPIENTS), /^[^\s@<>"',;]+@[^\s@<>"',;]+\.[a-z]{2,}$/i); }
  catch (err) { console.warn(`[Review] QA_RECIPIENTS ignored: ${err.message}`); return []; }
}

function getRecipients() {
  const list = store.readJson(RECIPIENTS_FILE, []);
  return Array.isArray(list) && list.length ? list : envRecipients();
}

function recipientsSource() {
  const list = store.readJson(RECIPIENTS_FILE, []);
  if (Array.isArray(list) && list.length) return store.PERSISTENT ? "saved" : "saved_temporary";
  return process.env.QA_RECIPIENTS ? "env" : "none";
}

function validateRecipients(list, emailRe) {
  if (!Array.isArray(list)) throw new Error("Send a list of QAs");
  if (list.length > 500) throw new Error("At most 500 QAs");
  const seen = new Set();
  return list.map((q, i) => {
    const name = String(q.name || "").trim().slice(0, 80);
    const email = String(q.email || "").trim().toLowerCase().slice(0, 200);
    const segments = (Array.isArray(q.segments) ? q.segments : String(q.segments || "").split(/[;|,]/)).map(s => String(s).trim()).filter(Boolean).slice(0, 30);
    if (!name) throw new Error(`Row ${i + 1}: name is missing`);
    if (!emailRe.test(email)) throw new Error(`Row ${i + 1}: "${email}" is not a valid email`);
    if (!segments.length) throw new Error(`Row ${i + 1}: add at least one segment`);
    const key = email;
    if (seen.has(key)) throw new Error(`Row ${i + 1}: ${email} is listed twice`);
    seen.add(key);
    return { name, email, segments };
  });
}

function saveRecipients(list, emailRe) {
  const clean = validateRecipients(list, emailRe);
  store.writeJson(RECIPIENTS_FILE, clean);
  return clean;
}

function qasFor(code, label, recipients) {
  const keys = new Set([norm(code), norm(label)]);
  return recipients.filter(q => q.segments.some(s => keys.has(norm(s)))).sort((a, b) => a.name.localeCompare(b.name));
}

// ---------------------------------------------------------------------------
// Review computation
// ---------------------------------------------------------------------------
function availableDays(a) {
  const counts = new Map();
  for (const d of a.calls.date) if (d) counts.set(d, (counts.get(d) || 0) + 1);
  return [...counts.entries()].sort((x, y) => (x[0] < y[0] ? 1 : -1)).map(([date, calls]) => ({ date, calls }));
}

function availableSegments(a) {
  const counts = new Map();
  for (const code of a.calls.template) {
    const c = code || "";
    counts.set(c, (counts.get(c) || 0) + 1);
  }
  return [...counts.entries()]
    .map(([code, calls]) => ({ code, label: segmentLabel(code), calls }))
    .sort((x, y) => x.label.localeCompare(y.label) || String(x.code).localeCompare(String(y.code)));
}

function matchesSegment(code, filter) {
  const f = String(filter || "").trim();
  if (!f || f.toLowerCase() === "all") return true;
  if (String(code || "") === f) return true;
  const nf = norm(f);
  return nf ? norm(code) === nf || norm(segmentLabel(code)) === nf : false;
}

function computeReview(a, { date, topN = 5, minEvaluated = 10, segment = "", recipients = getRecipients() } = {}) {
  if (!date || !/^\d{4}-\d{2}-\d{2}$/.test(date)) throw new Error("Pick a day");
  topN = Math.min(20, Math.max(1, Math.round(Number(topN) || 5)));
  minEvaluated = Math.min(10000, Math.max(1, Math.round(Number(minEvaluated) || 10)));
  const V = a.verdicts[0];
  const nP = a.parameters.length;

  // calls of that day, grouped by segment code
  const bySeg = new Map();
  for (let i = 0; i < a.calls.id.length; i++) {
    if (a.calls.date[i] !== date) continue;
    const code = a.calls.template[i] || "";
    if (!matchesSegment(code, segment)) continue;
    if (!bySeg.has(code)) bySeg.set(code, []);
    bySeg.get(code).push(i);
  }

  const segments = [], emails = [], warnings = [];
  for (const [code, idx] of [...bySeg.entries()].sort((x, y) => String(x[0]).localeCompare(String(y[0])))) {
    const label = segmentLabel(code);
    const counts = new Uint32Array(nP * 4);
    for (const i of idx) for (let p = 0; p < nP; p++) { const c = V[i * nP + p]; if (c !== 255) counts[p * 4 + c]++; }
    const ranked = a.parameters.map((p, k) => {
      const pass = counts[k * 4 + CODES.PASS], fail = counts[k * 4 + CODES.FAIL], na = counts[k * 4 + CODES.NA];
      const evaluated = pass + fail + na;
      return { index: k, name: p.name, pass, fail, na, evaluated, failPct: evaluated ? Math.round((fail / evaluated) * 10000) / 100 : 0 };
    }).filter(p => p.evaluated >= minEvaluated && p.fail > 0)
      .sort((x, y) => y.failPct - x.failPct || y.fail - x.fail || x.name.localeCompare(y.name));
    const top = ranked.slice(0, topN);

    // one row per failed call
    const rows = [];
    for (const i of idx) {
      const failed = top.filter(t => V[i * nP + t.index] === CODES.FAIL).map(t => t.name);
      if (failed.length) rows.push({ callId: a.calls.id[i], segment: label, segmentCode: code, failedParameters: failed, agent: a.calls.agent[i] || "" });
    }
    // busiest calls first so the even split also balances the work
    rows.sort((x, y) => y.failedParameters.length - x.failedParameters.length || String(x.callId).localeCompare(String(y.callId)));

    const qas = qasFor(code, label, recipients);
    const perQa = new Map(qas.map(q => [q.email, []]));
    rows.forEach((r, k) => {
      if (!qas.length) return;
      const q = qas[k % qas.length];
      r.qaName = q.name;
      r.qaEmail = q.email;
      perQa.get(q.email).push(r);
    });
    if (rows.length && !qas.length) warnings.push(`${label}: ${rows.length} failed call(s) but no QA is mapped to this segment. Add QAs for "${label}" or "${code}".`);
    if (!top.length) warnings.push(`${label}: no parameter had at least ${minEvaluated} evaluated calls with a Fail on ${date}.`);

    segments.push({ code, label, calls: idx.length, topParameters: top.map(({ index, ...t }) => t), failedCalls: rows.length, qas: qas.map(q => ({ name: q.name, email: q.email, calls: perQa.get(q.email).length })) });
    // one email per segment, to all of that segment's QAs; rows grouped by QA so each finds theirs
    const to = qas.filter(q => perQa.get(q.email).length).map(q => ({ name: q.name, email: q.email }));
    if (to.length) {
      const byQa = to.flatMap(q => perQa.get(q.email));
      emails.push({ to, segment: label, segmentCode: code, date, topParameters: top.map(t => ({ name: t.name, failPct: t.failPct })), perQa: to.map(q => ({ name: q.name, calls: perQa.get(q.email).length })), rows: byQa });
    }
  }
  if (!bySeg.size) warnings.push(`No calls on ${date} in this file.`);
  return { date, topN, minEvaluated, segments, emails, warnings };
}

// ---------------------------------------------------------------------------
// Email format template & custom draft rendering
// ---------------------------------------------------------------------------
function validateEmailTemplate(input) {
  const b = input && typeof input === "object" ? input : {};
  const str = (k, max, fb) => {
    if (b[k] === undefined || b[k] === null) return fb;
    return String(b[k]).replace(/\r\n/g, "\n").slice(0, max);
  };
  const tableMode = b.tableMode === "per_call" ? "per_call" : "grouped";
  return {
    subject: str("subject", 240, DEFAULT_EMAIL_TEMPLATE.subject).trim() || DEFAULT_EMAIL_TEMPLATE.subject,
    greeting: str("greeting", 120, DEFAULT_EMAIL_TEMPLATE.greeting).trim(),
    intro: str("intro", 1200, DEFAULT_EMAIL_TEMPLATE.intro).trim(),
    ask: str("ask", 1200, DEFAULT_EMAIL_TEMPLATE.ask).trim(),
    note: str("note", 800, DEFAULT_EMAIL_TEMPLATE.note).trim(),
    showTopParameters: b.showTopParameters === undefined ? DEFAULT_EMAIL_TEMPLATE.showTopParameters : Boolean(b.showTopParameters),
    topParametersLabel: str("topParametersLabel", 160, DEFAULT_EMAIL_TEMPLATE.topParametersLabel).trim() || DEFAULT_EMAIL_TEMPLATE.topParametersLabel,
    showQaSplit: b.showQaSplit === undefined ? DEFAULT_EMAIL_TEMPLATE.showQaSplit : Boolean(b.showQaSplit),
    qaSplitLabel: str("qaSplitLabel", 160, DEFAULT_EMAIL_TEMPLATE.qaSplitLabel).trim() || DEFAULT_EMAIL_TEMPLATE.qaSplitLabel,
    tableMode,
    colParameter: str("colParameter", 60, DEFAULT_EMAIL_TEMPLATE.colParameter).trim() || "Parameter",
    colCallIds: str("colCallIds", 60, DEFAULT_EMAIL_TEMPLATE.colCallIds).trim() || "Call IDs",
    colSegment: str("colSegment", 60, DEFAULT_EMAIL_TEMPLATE.colSegment).trim() || "Segment",
    colAgent: str("colAgent", 60, DEFAULT_EMAIL_TEMPLATE.colAgent).trim() || "Agent",
    colQaName: str("colQaName", 60, DEFAULT_EMAIL_TEMPLATE.colQaName).trim() || "QA name",
    closing: str("closing", 240, DEFAULT_EMAIL_TEMPLATE.closing).trim()
  };
}

const TEMPLATE_VARIABLES = [
  { key: "segment", label: "{{segment}}", desc: "Readable segment name (e.g. O3 Male)" },
  { key: "segment_code", label: "{{segment_code}}", desc: "Raw group_code (e.g. O3_MALE_PROBEG)" },
  { key: "date", label: "{{date}}", desc: "Formatted day (e.g. 1 December 2026)" },
  { key: "iso_date", label: "{{iso_date}}", desc: "ISO day (e.g. 2026-12-01)" },
  { key: "calls", label: "{{calls}}", desc: "Number of failed calls" },
  { key: "calls_word", label: "{{calls_word}}", desc: "\"call\" or \"calls\"" },
  { key: "top_count", label: "{{top_count}}", desc: "Number of top parameters" },
  { key: "top_parameters", label: "{{top_parameters}}", desc: "Top failing parameters with Fail %" },
  { key: "qa_split", label: "{{qa_split}}", desc: "Calls per QA split" },
  { key: "due_by", label: "{{due_by}}", desc: "Review due-by text" },
  { key: "sender", label: "{{sender}}", desc: "Sender name" }
];

function templateKey(seg) {
  const s = String(seg || "").trim();
  if (!s || s.toLowerCase() === "all" || s === "__all__") return "all";
  return norm(segmentLabel(s)) || norm(s);
}

function normalizeTemplateBundle(raw) {
  if (!raw || typeof raw !== "object") return { default: { ...DEFAULT_EMAIL_TEMPLATE }, bySegment: {} };
  if ("default" in raw || "bySegment" in raw) {
    const bySeg = {};
    if (raw.bySegment && typeof raw.bySegment === "object") {
      for (const [k, v] of Object.entries(raw.bySegment)) {
        const nk = templateKey(k);
        if (nk && nk !== "all" && v && typeof v === "object") bySeg[nk] = validateEmailTemplate(v);
      }
    }
    return { default: validateEmailTemplate(raw.default), bySegment: bySeg };
  }
  return { default: validateEmailTemplate(raw), bySegment: {} };
}

function getTemplateBundle() {
  const saved = store.readJson(TEMPLATE_FILE, null);
  if (saved && typeof saved === "object") return normalizeTemplateBundle(saved);
  if (process.env.REVIEW_EMAIL_TEMPLATE) {
    try { return normalizeTemplateBundle(JSON.parse(process.env.REVIEW_EMAIL_TEMPLATE)); } catch { /* ignore invalid env */ }
  }
  return { default: { ...DEFAULT_EMAIL_TEMPLATE }, bySegment: {} };
}

function getEmailTemplate(segment = "") {
  const b = getTemplateBundle();
  const k = templateKey(segment);
  if (k && k !== "all" && b.bySegment[k]) return b.bySegment[k];
  return b.default;
}

function templateSource() {
  const saved = store.readJson(TEMPLATE_FILE, null);
  if (saved && typeof saved === "object") return store.PERSISTENT ? "saved" : "saved_temporary";
  return process.env.REVIEW_EMAIL_TEMPLATE ? "env" : "default";
}

function saveEmailTemplate(input) {
  const b = input && typeof input === "object" ? input : {};
  const scope = templateKey(b.scope);
  if (b.reset) {
    if (scope === "all") {
      store.remove(TEMPLATE_FILE);
      return getTemplateBundle();
    }
    const bundle = getTemplateBundle();
    delete bundle.bySegment[scope];
    store.writeJson(TEMPLATE_FILE, bundle);
    return bundle;
  }
  const clean = validateEmailTemplate(b.template || b);
  if (scope === "all") {
    const next = { default: clean, bySegment: {} };
    store.writeJson(TEMPLATE_FILE, next);
    return next;
  }
  const bundle = getTemplateBundle();
  bundle.bySegment[scope] = clean;
  store.writeJson(TEMPLATE_FILE, bundle);
  return bundle;
}

function fillPlaceholders(tpl, vars) {
  return String(tpl || "").replace(/\{\{([a-z0-9_]+)\}\}/gi, (_, k) => (vars[k] !== undefined ? String(vars[k]) : ""));
}

const escHtml = s => String(s === undefined || s === null ? "" : s).replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;").replace(/'/g, "&#39;");
function prettyDate(iso) {
  const [y, m, d] = iso.split("-").map(Number);
  const months = ["January", "February", "March", "April", "May", "June", "July", "August", "September", "October", "November", "December"];
  return `${d} ${months[m - 1]} ${y}`;
}

// Table rows: one parameter per row and one QA per row, with that QA's failed call IDs grouped.
// Parameters in Fail % order, QAs in list order. A call failing two top parameters appears under both.
function groupRows(e) {
  const qaOrder = (e.perQa || []).map(q => q.name);
  for (const r of e.rows) if (!qaOrder.includes(r.qaName)) qaOrder.push(r.qaName);
  const groups = [];
  for (const t of e.topParameters) {
    for (const qa of qaOrder) {
      const callIds = e.rows.filter(r => r.qaName === qa && r.failedParameters.includes(t.name)).map(r => r.callId);
      if (callIds.length) groups.push({ parameter: t.name, failPct: t.failPct, callIds, segment: e.segment, qaName: qa });
    }
  }
  return groups;
}

function perCallRows(e) {
  const rows = [];
  for (const r of (e.rows || [])) {
    rows.push({
      parameter: (r.failedParameters || []).join(", "),
      callIds: [r.callId],
      segment: e.segment,
      agent: r.agent || "-",
      qaName: r.qaName || ""
    });
  }
  return rows;
}

function draftEmail(e, { senderName = "", dueBy = "end of day tomorrow", template = null, custom = null } = {}) {
  const tpl = validateEmailTemplate(template || getEmailTemplate());
  const c = custom && typeof custom === "object" ? custom : {};
  const day = prettyDate(e.date);
  const n = e.rows.length;
  const topLine = (e.topParameters || []).map(t => `${t.name} (${t.failPct}%)`).join(", ");
  const split = (e.perQa || []).map(q => `${q.name}: ${q.calls}`).join(", ");
  const defaultSign = senderName ? `Thanks,\n${senderName}` : "Thanks";
  const vars = {
    segment: e.segment,
    segment_code: e.segmentCode || "",
    date: day,
    iso_date: e.date,
    calls: String(n),
    calls_word: n === 1 ? "call" : "calls",
    top_count: String((e.topParameters || []).length),
    top_parameters: topLine,
    qa_split: split,
    due_by: dueBy,
    sender: senderName || "Traya Auto QA"
  };

  const subject = (c.subject !== undefined ? String(c.subject) : fillPlaceholders(tpl.subject, vars)).replace(/[\r\n]+/g, " ").trim();
  const greeting = (c.greeting !== undefined ? String(c.greeting) : fillPlaceholders(tpl.greeting, vars)).trim();
  const intro = (c.intro !== undefined ? String(c.intro) : fillPlaceholders(tpl.intro, vars)).trim();
  const ask = (c.ask !== undefined ? String(c.ask) : fillPlaceholders(tpl.ask, vars)).trim();
  const note = (c.note !== undefined ? String(c.note) : fillPlaceholders(tpl.note, vars)).trim();
  const showTopParameters = c.showTopParameters !== undefined ? Boolean(c.showTopParameters) : tpl.showTopParameters;
  const showQaSplit = c.showQaSplit !== undefined ? Boolean(c.showQaSplit) : tpl.showQaSplit;
  const topLabel = fillPlaceholders(tpl.topParametersLabel, vars).trim();
  const splitLabel = fillPlaceholders(tpl.qaSplitLabel, vars).trim();
  const tableMode = c.tableMode === "per_call" ? "per_call" : c.tableMode === "grouped" ? "grouped" : tpl.tableMode;
  const rawClosing = c.closing !== undefined ? String(c.closing) : (tpl.closing ? fillPlaceholders(tpl.closing, vars) : defaultSign);
  const sign = rawClosing.trim() || defaultSign;

  const isPerCall = tableMode === "per_call";
  const tableRows = isPerCall ? perCallRows(e) : groupRows(e);
  const headers = isPerCall
    ? [tpl.colParameter, tpl.colCallIds, tpl.colSegment, tpl.colAgent, tpl.colQaName]
    : [tpl.colParameter, tpl.colCallIds, tpl.colSegment, tpl.colQaName];

  const textLines = [];
  if (greeting) textLines.push(greeting, "");
  if (intro) textLines.push(intro, "");
  if (ask) textLines.push(ask, "");
  if (note) textLines.push(note, "");
  if (showTopParameters && topLine) textLines.push(`${topLabel} ${topLine}.`);
  if (showQaSplit && split) textLines.push(`${splitLabel} ${split}.`);
  if ((showTopParameters && topLine) || (showQaSplit && split)) textLines.push("");
  textLines.push(headers.join(" | "));
  for (const g of tableRows) {
    textLines.push(
      isPerCall
        ? `${g.parameter} | ${g.callIds.join(", ")} | ${g.segment} | ${g.agent} | ${g.qaName}`
        : `${g.parameter} | ${g.callIds.join(", ")} | ${g.segment} | ${g.qaName}`
    );
  }
  textLines.push("", sign);
  const text = textLines.join("\n");

  const th = "padding:8px 10px;border:1px solid #d0d5dd;background:#f2f4f7;text-align:left;font-size:13px;";
  const td = "padding:7px 10px;border:1px solid #d0d5dd;font-size:13px;vertical-align:top;";
  const nlHtml = s => escHtml(s).replace(/\r?\n/g, "<br>");
  const bodyRowsHtml = tableRows.map(g =>
    isPerCall
      ? `<tr><td style="${td}font-weight:bold;">${escHtml(g.parameter)}</td><td style="${td}font-family:Consolas,Menlo,monospace;font-size:12px;">${g.callIds.map(escHtml).join("<br>")}</td><td style="${td}">${escHtml(g.segment)}</td><td style="${td}">${escHtml(g.agent)}</td><td style="${td}">${escHtml(g.qaName)}</td></tr>`
      : `<tr><td style="${td}font-weight:bold;">${escHtml(g.parameter)}</td><td style="${td}font-family:Consolas,Menlo,monospace;font-size:12px;">${g.callIds.map(escHtml).join("<br>")}</td><td style="${td}">${escHtml(g.segment)}</td><td style="${td}">${escHtml(g.qaName)}</td></tr>`
  ).join("\n");

  const html = `<!DOCTYPE html><html><body style="margin:0;padding:16px;font-family:Arial,Helvetica,sans-serif;color:#101828;font-size:14px;line-height:1.5;">
${greeting ? `<p>${nlHtml(greeting)}</p>` : ""}
${intro ? `<p>${nlHtml(intro)}</p>` : ""}
${ask ? `<p>${nlHtml(ask)}</p>` : ""}
${note ? `<p style="background:#f8fafc;border-left:3px solid #cbd5e1;padding:8px 12px;">${nlHtml(note)}</p>` : ""}
${showTopParameters && topLine ? `<p><strong>${escHtml(topLabel)}</strong> ${escHtml(topLine)}.</p>` : ""}
${showQaSplit && split ? `<p><strong>${escHtml(splitLabel)}</strong> ${escHtml(split)}.</p>` : ""}
<table cellpadding="0" cellspacing="0" style="border-collapse:collapse;margin:8px 0 12px;">
<thead><tr>${headers.map(h => `<th style="${th}">${escHtml(h)}</th>`).join("")}</tr></thead>
<tbody>
${bodyRowsHtml}
</tbody></table>
<p>${nlHtml(sign)}</p>
</body></html>`;

  return {
    subject,
    text,
    html,
    draftFields: {
      subject, greeting, intro, ask, note,
      showTopParameters, showQaSplit,
      topParametersLine: topLine ? `${topLabel} ${topLine}.` : "",
      qaSplitLine: split ? `${splitLabel} ${split}.` : "",
      tableMode, headers, rows: tableRows, closing: sign
    }
  };
}

// ---------------------------------------------------------------------------
// Send log (prevents sending the same day and segment twice by mistake)
// ---------------------------------------------------------------------------
function readLog() {
  const log = store.readJson(LOG_FILE, []);
  return Array.isArray(log) ? log : [];
}
function appendLog(entries) {
  const log = readLog().concat(entries).slice(-5000);
  store.writeJson(LOG_FILE, log);
}
function alreadySent(segmentCode, date) {
  return readLog().filter(l => l.segmentCode === segmentCode && l.date === date && l.status === "sent");
}

module.exports = {
  DEFAULT_EMAIL_TEMPLATE, TEMPLATE_VARIABLES, templateKey, getTemplateBundle, getEmailTemplate, templateSource, validateEmailTemplate, saveEmailTemplate,
  groupRows, perCallRows, parseRecipientLines, recipientsSource, segmentLabel, getRecipients, saveRecipients, validateRecipients, availableDays, availableSegments, computeReview, draftEmail, readLog, appendLog, alreadySent, prettyDate
};
