// Parses one audit worksheet (rows from XLSX.utils.sheet_to_json(ws, { header: 1 }))
// into calls with spec-normalised verdicts. Shared by the dashboard and the pipeline.
const { normalizeVerdict, normalizeDate } = require("./rules");

const META_HEADERS = new Set([
  "sr. no", "sr . no", "sr .no", "sr no", "sl no", "slno", "s no.", "s.no", "s no",
  "date", "call id", "callid", "qa name", "aht", "status", "parameters", "call duration"
]);

function clean(v) {
  return v === undefined || v === null ? "" : String(v).trim();
}

const CANONICAL = { P: "pass", F: "fail", N: "na", "": "" };
function isCanonical(raw, v) {
  return clean(raw).toLowerCase() === CANONICAL[v];
}

function isTranscriptError(val) {
  const s = clean(val).toLowerCase();
  return s === "yes" || s === "true" || s === "1" || s === "error" || s === "y";
}

function findColumns(raw) {
  const r0 = raw[0] || [];
  const r1 = raw[1] || [];
  const cols = { date: -1, callId: -1, qa: -1, aht: -1, reasoning: -1 };
  for (const row of [r0, r1]) {
    for (let c = 0; c < Math.min(15, row.length); c++) {
      const h = clean(row[c]).toLowerCase();
      if (!h) continue;
      if (cols.callId === -1 && (h === "call id" || h === "callid" || (h.includes("call") && /\bid\b/.test(h)))) cols.callId = c;
      if (cols.date === -1 && /\bdate\b/.test(h)) cols.date = c;
      if (cols.qa === -1 && (/\bqa\b/.test(h) || h.includes("auditor")) && !/auto|manual/.test(h)) cols.qa = c;
      if (cols.aht === -1 && /\baht\b/.test(h)) cols.aht = c;
      if (row === r0 && cols.reasoning === -1 && (h.includes("reasoning") || h.includes("outcome is invalid"))) cols.reasoning = c;
    }
  }
  // Content fallbacks (e.g. PC Male labels the call ID column "h")
  const sample = raw.slice(2, 40).filter(r => r && r.some(v => clean(v)));
  const need = Math.max(1, Math.min(3, sample.length)); // small tabs still work
  const looksLikeCallId = v => /vce-/i.test(clean(v));
  if (cols.callId === -1 || !sample.some(r => looksLikeCallId(r[cols.callId]))) {
    for (let c = 0; c < 12; c++) {
      if (sample.filter(r => looksLikeCallId(r[c])).length >= need) { cols.callId = c; break; }
    }
  }
  if (cols.date === -1) {
    for (let c = 0; c < 12; c++) {
      if (c === cols.callId) continue;
      if (sample.filter(r => normalizeDate(r[c])).length >= need) { cols.date = c; break; }
    }
  }
  return cols;
}

function findParameters(raw) {
  const r0 = raw[0] || [];
  const r1 = raw[1] || [];
  const params = [];
  let current = null;
  const width = Math.max(r0.length, r1.length);
  for (let c = 0; c < width; c++) {
    const head = clean(r0[c]);
    if (head) {
      const lower = head.toLowerCase();
      if (META_HEADERS.has(lower) || lower.includes("reasoning") || lower.includes("outcome is invalid")) {
        current = null;
      } else {
        current = { name: head.replace(/\s+/g, " ").trim(), autoCol: -1, manualCol: -1, errorCol: -1 };
        params.push(current);
      }
    }
    if (!current) continue;
    const sub = clean(r1[c]).toLowerCase();
    if (current.autoCol === -1 && sub.includes("auto") && sub.includes("qa")) current.autoCol = c;
    else if (current.manualCol === -1 && sub.includes("manual") && sub.includes("qa")) current.manualCol = c;
    else if (current.errorCol === -1 && (sub.includes("transcript") || sub.includes("error"))) current.errorCol = c;
  }
  const valid = params.filter(p => p.autoCol !== -1 && p.manualCol !== -1);
  // Duplicate parameter names would overwrite each other; make them unique
  const seen = new Map();
  for (const p of valid) {
    const n = seen.get(p.name) || 0;
    seen.set(p.name, n + 1);
    if (n > 0) p.name = `${p.name} (${n + 1})`;
  }
  valid.forEach((p, i) => { p.id = `p_${i + 1}`; });
  return { parameters: valid, withoutManual: params.filter(p => p.autoCol === -1 || p.manualCol === -1).map(p => p.name) };
}

function normalizeAHT(raw) {
  if (raw === undefined || raw === null || raw === "") return "-";
  if (raw instanceof Date) {
    return `${String(raw.getUTCMinutes()).padStart(2, "0")}:${String(raw.getUTCSeconds()).padStart(2, "0")}`;
  }
  if (typeof raw === "number") {
    const totalSec = raw < 1 ? Math.round(raw * 86400) : Math.round(raw * 60);
    return `${String(Math.floor(totalSec / 60)).padStart(2, "0")}:${String(totalSec % 60).padStart(2, "0")}`;
  }
  return clean(raw) || "-";
}

/**
 * @param {Array<Array>} raw  rows from sheet_to_json(ws, { header: 1 })
 * @param {object} opts       { overrides, segmentId, today }
 */
function parseRows(raw, opts = {}) {
  if (!Array.isArray(raw) || raw.length < 3) return null;
  const overrides = opts.overrides || {};
  const cols = findColumns(raw);
  const { parameters, withoutManual } = findParameters(raw);

  const calls = [];
  const issues = {
    skippedNoVerdict: 0,       // rows with a call ID but no P, F or N anywhere (spec 3.3)
    unparsedDates: [],          // rows kept but with a date that could not be read
    unparsedDateCount: 0,
    unmappedValues: {},         // non-empty cell text that is not P, F or N
    duplicateRows: 0
  };
  const seenIds = new Set();

  for (let r = 2; r < raw.length; r++) {
    const row = raw[r];
    if (!row) continue;
    const callId = clean(row[cols.callId]);
    if (!callId) continue;

    const params = {};
    let hasVerdict = false;
    let disagreements = 0;
    let anyError = false;

    for (const p of parameters) {
      const autoRaw = row[p.autoCol];
      const manualRaw = row[p.manualCol];
      const auto = normalizeVerdict(autoRaw);
      const manual = normalizeVerdict(manualRaw);
      for (const [v, rawV] of [[auto, autoRaw], [manual, manualRaw]]) {
        if (!v && clean(rawV)) issues.unmappedValues[clean(rawV)] = (issues.unmappedValues[clean(rawV)] || 0) + 1;
      }
      if (!auto && !manual) continue; // nothing evaluated for this parameter on this row
      hasVerdict = true;

      const key = `${opts.segmentId}_${callId}_${p.name}`;
      const error = overrides[key] !== undefined ? Boolean(overrides[key]) : isTranscriptError(p.errorCol !== -1 ? row[p.errorCol] : null);
      if (error) anyError = true;
      if ((auto === "F" && manual === "P") || (auto === "P" && manual === "F")) disagreements++;
      const entry = { auto, manual, error };
      // Keep the raw text only when it is not already the canonical word (keeps the cache small)
      if (!isCanonical(autoRaw, auto)) entry.autoRaw = autoRaw === undefined ? null : autoRaw;
      if (!isCanonical(manualRaw, manual)) entry.manualRaw = manualRaw === undefined ? null : manualRaw;
      params[p.name] = entry;
    }

    if (!hasVerdict) { issues.skippedNoVerdict++; continue; }

    const rawDate = cols.date !== -1 ? row[cols.date] : null;
    const date = normalizeDate(rawDate, { today: opts.today });
    if (!date) {
      issues.unparsedDateCount++;
      if (issues.unparsedDates.length < 50) issues.unparsedDates.push({ row: r + 1, callId, rawDate: rawDate === undefined || rawDate === null ? "" : String(rawDate) });
    }

    const callKey = `${opts.segmentId}_${callId}`;
    if (overrides[callKey] !== undefined) anyError = Boolean(overrides[callKey]);

    if (seenIds.has(callId)) issues.duplicateRows++;
    seenIds.add(callId);

    calls.push({
      id: callId,
      row: r + 1,
      date: date ? date.iso : null,
      rawDate: rawDate === undefined || rawDate === null ? "" : String(rawDate),
      auditor: clean(row[cols.qa]) || "Unassigned",
      aht: normalizeAHT(cols.aht !== -1 ? row[cols.aht] : null),
      reasoning: cols.reasoning !== -1 ? clean(row[cols.reasoning]) : "",
      disagreements,
      hasTranscriptError: anyError,
      params
    });
  }

  return {
    columns: cols,
    parameters: parameters.map(p => ({ id: p.id, name: p.name })),
    parametersWithoutManual: withoutManual,
    calls,
    uniqueCalls: seenIds.size,
    issues
  };
}

module.exports = { parseRows, findColumns, findParameters, normalizeAHT, isTranscriptError };
