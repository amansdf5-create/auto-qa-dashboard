// Daily fail review: for one day of an uploaded Auto QA export, per segment (group_code):
//   1. rank parameters by Fail % that day (minimum evaluated calls), take the top N (default 5)
//   2. collect every call where any of those parameters is Fail (one row per call)
//   3. split the calls evenly among the QAs mapped to that segment
//   4. draft one email per QA with a table: Call ID | Segment | Failed parameter(s) | QA name
const { CODES } = require("./engine");
const store = require("../store");

const RECIPIENTS_FILE = "qa_recipients.json";
const LOG_FILE = "review_send_log.json";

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
// Email content
// ---------------------------------------------------------------------------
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

function draftEmail(e, { senderName = "", dueBy = "end of day tomorrow" } = {}) {
  const day = prettyDate(e.date);
  const n = e.rows.length;
  const subject = `Auto QA fails to review: ${e.segment}, ${day} (${n} call${n === 1 ? "" : "s"})`;
  const topLine = e.topParameters.map(t => `${t.name} (${t.failPct}%)`).join(", ");
  const intro = `Please find below the ${n} ${e.segment} call${n === 1 ? "" : "s"} from ${day} that Auto QA marked Fail on at least one of the ${e.topParameters.length} parameters with the highest Fail % that day.`;
  const ask = `Each call has a QA name against it. Please pick up the calls with your name, listen to the recording, check the failed parameter(s) and confirm whether the Fail is correct. Please complete the review by ${dueBy}.`;
  const split = (e.perQa || []).map(q => `${q.name}: ${q.calls}`).join(", ");
  const sign = senderName ? `Thanks,\n${senderName}` : "Thanks";

  const text = [
    "Hi team,", "", intro, "", ask, "",
    `Top parameters by Fail % on ${day}: ${topLine}.`,
    split ? `Calls per QA: ${split}.` : "", "",
    "Parameter | Call IDs | Segment | QA name",
    ...groupRows(e).map(g => `${g.parameter} | ${g.callIds.join(", ")} | ${g.segment} | ${g.qaName}`), "",
    sign
  ].join("\n");

  const th = "padding:8px 10px;border:1px solid #d0d5dd;background:#f2f4f7;text-align:left;font-size:13px;";
  const td = "padding:7px 10px;border:1px solid #d0d5dd;font-size:13px;vertical-align:top;";
  const html = `<!DOCTYPE html><html><body style="margin:0;padding:16px;font-family:Arial,Helvetica,sans-serif;color:#101828;font-size:14px;line-height:1.5;">
<p>Hi team,</p>
<p>${escHtml(intro)}</p>
<p>${escHtml(ask)}</p>
<p><strong>Top parameters by Fail % on ${escHtml(day)}:</strong> ${escHtml(topLine)}.</p>
${split ? `<p><strong>Calls per QA:</strong> ${escHtml(split)}.</p>` : ""}
<table cellpadding="0" cellspacing="0" style="border-collapse:collapse;margin:8px 0 12px;">
<thead><tr><th style="${th}">Parameter</th><th style="${th}">Call IDs</th><th style="${th}">Segment</th><th style="${th}">QA name</th></tr></thead>
<tbody>
${groupRows(e).map(g => `<tr><td style="${td}font-weight:bold;">${escHtml(g.parameter)}</td><td style="${td}font-family:Consolas,Menlo,monospace;font-size:12px;">${g.callIds.map(escHtml).join("<br>")}</td><td style="${td}">${escHtml(g.segment)}</td><td style="${td}">${escHtml(g.qaName)}</td></tr>`).join("\n")}
</tbody></table>
<p>${senderName ? `Thanks,<br>${escHtml(senderName)}` : "Thanks"}</p>
</body></html>`;
  return { subject, text, html };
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
  groupRows, parseRecipientLines, recipientsSource, segmentLabel, getRecipients, saveRecipients, validateRecipients, availableDays, availableSegments, computeReview, draftEmail, readLog, appendLog, alreadySent, prettyDate };
