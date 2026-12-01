// Dump analysis engine (pure functions, no I/O).
//
// Input: rows from a CSV or Excel tab (array of arrays, first row(s) = headers).
// Output: one verdict per call per parameter, in a compact typed array, plus summaries.
//
// Supported layouts (detected automatically):
//   audit : audit-sheet tabs (row 1 parameter names, row 2 "Auto QA" / "Manual QA")
//   wide  : one row per call, one column per parameter (or sub-parameter)
//   long  : one row per call and parameter (columns like call_id, parameter, result)
//   json  : one or more columns holding the Auto QA JSON output per call
//
// Verdicts follow the Traya spec (rules.normalizeVerdict). Sub-parameters roll up to one
// verdict per call: any Fail -> Fail, otherwise any Pass -> Pass, otherwise any NA -> NA,
// otherwise Null (no Pass, Fail or NA at all; kept separate from NA).
const { normalizeVerdict, normalizeDate, weekOfMonth } = require("../rules");
const { parseRows } = require("../sheetParser");

const NULL = 0, PASS = 1, FAIL = 2, NA = 3;
const CODE = { P: PASS, F: FAIL, N: NA, "": NULL };
const LIMITS = { maxRows: 200000, maxCells: 25000000, maxColumns: 2000, maxGroups: 1000 };

const SUB_SEPARATORS = [" >> ", " > ", " :: ", " | ", " → ", "__"];
const NULL_WORDS = new Set(["null", "none", "nil", "-", "--", "n.a.", "not evaluated", "not applicable"]);
const VERDICT_KEYS = ["verdict", "result", "status", "outcome", "answer", "decision", "final_verdict", "final_result", "rating"];
const WRAPPER_KEYS = new Set(["parameters", "parameter_results", "results", "evaluation", "evaluations", "output", "data", "response", "scores", "checks", "audit"]);
const CONTAINER_KEYS = new Set(["sub_parameters", "subparameters", "sub_params", "subparams", "sub_parameter_results", "children", "items", "checks", "sub_checks", "criteria", "details"]);
const IGNORE_KEYS = /^(reason|reasons|reasoning|evidence|explanation|comment|comments|justification|quote|quotes|notes?|summary|confidence|timestamp|span|excerpt)$/i;

// Auto QA export cells: "<score> / <n>P / <n>F / <n>NA", e.g. "2.00 / 4P / 1F / 0NA" or "null / 0P / 0F / 5NA"
const COUNT_CELL = /^\s*(null|none|-|-?\d+(?:\.\d+)?)\s*\/\s*(\d+)\s*P\s*\/\s*(\d+)\s*F\s*\/\s*(\d+)\s*NA\s*$/i;
function parseCountCell(raw) {
  const m = COUNT_CELL.exec(raw === undefined || raw === null ? "" : String(raw));
  if (!m) return null;
  const score = /^-?\d/.test(m[1]) ? Number(m[1]) : null;
  return { score, p: Number(m[2]), f: Number(m[3]), n: Number(m[4]) };
}

const clean = v => (v === undefined || v === null ? "" : String(v).trim());
const combine = (a, b) => (a === FAIL || b === FAIL ? FAIL : a === PASS || b === PASS ? PASS : a === NA || b === NA ? NA : NULL);

function verdictCode(raw) {
  return CODE[normalizeVerdict(raw)];
}
function isVerdictLike(raw) {
  const s = clean(raw);
  if (!s) return false;
  return normalizeVerdict(s) !== "" || NULL_WORDS.has(s.toLowerCase());
}

// evaluated_at style timestamps: ISO with zone -> India date; plain "yyyy-mm-dd hh:mm" -> its date
function parseDumpDate(raw, today) {
  const s = clean(raw);
  if (!s) return null;
  // JavaScript Date strings: "Sun Nov 29 2026 17:05:04 GMT+0000 (Coordinated Universal Time)"
  const js = s.match(/^[A-Za-z]{3}\s+([A-Za-z]{3}\s+\d{1,2}\s+\d{4}\s+\d{1,2}:\d{2}(?::\d{2})?)\s+GMT([+-]\d{2})(\d{2})/);
  if (js) {
    const d = new Date(`${js[1]} GMT${js[2]}${js[3]}`);
    if (!isNaN(d)) {
      const ist = new Date(d.getTime() + 330 * 60000);
      const r = normalizeDate(ist.toISOString().slice(0, 10), { today });
      return r ? r.iso : null;
    }
  }
  const iso = s.match(/^(\d{4})-(\d{2})-(\d{2})(?:[T\s](\d{2}):(\d{2})(?::(\d{2}))?(?:\.\d+)?\s*(Z|[+-]\d{2}:?\d{2})?)?$/i);
  if (iso && iso[7]) {
    const d = new Date(s.replace(" ", "T"));
    if (!isNaN(d)) {
      const ist = new Date(d.getTime() + 330 * 60000);
      const r = normalizeDate(ist.toISOString().slice(0, 10), { today });
      return r ? r.iso : null;
    }
  }
  if (iso) {
    const r = normalizeDate(`${iso[1]}-${iso[2]}-${iso[3]}`, { today });
    return r ? r.iso : null;
  }
  const r = normalizeDate(raw, { today });
  return r ? r.iso : null;
}

// ---------------------------------------------------------------------------
// Column roles
// ---------------------------------------------------------------------------
const ROLE_PATTERNS = {
  id: [/^call[\s_-]*id$/, /call[\s_-]*id/, /^callid$/, /(recording|interaction|conversation|session)[\s_-]*id/, /^id$/, /(lead|case|ticket|order)[\s_-]*id/],
  date: [/evaluated[\s_-]*at/, /evaluation[\s_-]*(date|time)/, /audit[\s_-]*date/, /^date$/, /call[\s_-]*(start[\s_-]*)?(date|time)/, /created[\s_-]*at/, /date|time/],
  agent: [/^agent([\s_-]*name)?$/, /agent|counsell?or|coach|advisor|executive|employee|caller/],
  auditor: [/auditor/, /^qa[\s_-]*name$/, /qa[\s_-]*(by|name)/],
  template: [/template/, /group[\s_-]*code/, /segment|cohort|static|campaign|process|queue|disposition[\s_-]*type/],
  qaScore: [/^qa[\s_-]*score$/, /^(total|overall)[\s_-]*score$/],
  critical: [/critical[\s_-]*fail/, /is[\s_-]*critical/]
};

function pickRole(headers, role, taken, prof) {
  // A column full of verdicts or JSON is never an ID, date, agent, auditor or template column
  const isData = idx => prof[idx] && prof[idx].nonEmpty && (prof[idx].verdict + prof[idx].json + prof[idx].counts) / prof[idx].nonEmpty >= 0.5;
  for (const re of ROLE_PATTERNS[role]) {
    const i = headers.findIndex((h, idx) => !taken.has(idx) && !isData(idx) && re.test(h));
    if (i !== -1) return i;
  }
  return -1;
}

function profileColumns(rows, headerIdx, width) {
  // First 500 rows plus up to 2,500 rows spread evenly over the rest, so sparse columns are found
  const data = rows.length - headerIdx - 1;
  const sample = rows.slice(headerIdx + 1, headerIdx + 501);
  const step = Math.max(1, Math.floor((data - 500) / 2500));
  for (let i = headerIdx + 501; i < rows.length; i += step) sample.push(rows[i]);
  const prof = [];
  for (let c = 0; c < width; c++) {
    let nonEmpty = 0, verdict = 0, json = 0, real = 0, counts = 0;
    for (const r of sample) {
      const v = r ? clean(r[c]) : "";
      if (!v) continue;
      nonEmpty++;
      if (COUNT_CELL.test(v)) counts++;
      else if (isVerdictLike(v)) { verdict++; if (normalizeVerdict(v) !== "") real++; }
      else if ((v[0] === "{" && v[v.length - 1] === "}") || (v[0] === "[" && v[v.length - 1] === "]")) json++;
    }
    prof.push({ nonEmpty, verdict, json, real, counts });
  }
  return prof;
}

function findHeaderRow(rows) {
  let best = 0, bestCount = -1;
  for (let i = 0; i < Math.min(5, rows.length); i++) {
    const count = (rows[i] || []).filter(v => clean(v) && isNaN(Number(v))).length;
    if (count > bestCount) { best = i; bestCount = count; }
  }
  return best;
}

function splitSub(name, separator) {
  const seps = separator ? [separator] : SUB_SEPARATORS;
  for (const s of seps) {
    const i = name.indexOf(s);
    if (i > 0) return { param: name.slice(0, i).trim(), sub: name.slice(i + s.length).trim() };
  }
  return { param: name, sub: null };
}

// ---------------------------------------------------------------------------
// JSON cells (Auto QA output). Collects [parameterPath[], verdictRaw] pairs.
// ---------------------------------------------------------------------------
function walkJson(node, path, out, depth = 0) {
  if (depth > 8 || node === null || node === undefined) return;
  if (Array.isArray(node)) {
    for (const el of node) {
      if (el && typeof el === "object" && !Array.isArray(el)) {
        const nameKey = ["name", "parameter", "param", "parameter_name", "title", "label", "question", "criteria"].find(k => typeof el[k] === "string");
        walkJson(el, nameKey ? [...path, el[nameKey]] : path, out, depth + 1);
      }
    }
    return;
  }
  if (typeof node === "object") {
    const vk = VERDICT_KEYS.find(k => k in node && (typeof node[k] === "string" || typeof node[k] === "boolean"));
    if (vk && path.length) out.push([path, node[vk]]);
    for (const [k, v] of Object.entries(node)) {
      if (k === vk || IGNORE_KEYS.test(k) || ["name", "parameter", "param", "parameter_name", "title", "label"].includes(k)) continue;
      const lk = k.toLowerCase();
      const nextPath = (WRAPPER_KEYS.has(lk) && path.length === 0) || (CONTAINER_KEYS.has(lk) && path.length > 0) ? path : [...path, k];
      if (v && typeof v === "object") walkJson(v, nextPath, out, depth + 1);
      else if (typeof v === "string" && isVerdictLike(v) && !vk) out.push([nextPath, v]);
    }
    return;
  }
  if (typeof node === "string" && isVerdictLike(node) && path.length) out.push([path, node]);
}

// ---------------------------------------------------------------------------
// Builder: accumulates one rolled-up verdict per call per parameter
// ---------------------------------------------------------------------------
class Builder {
  constructor(sources) {
    this.sources = sources;
    this.callIndex = new Map();
    this.calls = { id: [], date: [], agent: [], template: [], auditor: [] };
    this.paramIndex = new Map();
    this.params = [];          // { name, subs: Set }
    // Per source, per call: a small byte array indexed by parameter; 0 = not present, else code + 1
    this.rows = sources.map(() => []);
    this.unmapped = new Map();
    this.rowsUsed = 0;
    // Auto QA export extras (only filled for "score / P / F / NA" cells)
    this.hasCounts = false;
    this.sub = [];     // per call: Uint16Array(3 * params) of summed P, F, NA checks
    this.score = [];   // per call: Float32Array(params) of the parameter score (NaN = none)
    this.qa = [];      // per call: qa_score
    this.crit = [];    // per call: 1 critical fail, 0 not, undefined unknown
  }
  callExtras(ci, qaScoreRaw, criticalRaw) {
    const q = clean(qaScoreRaw);
    if (q !== "" && !isNaN(Number(q)) && this.qa[ci] === undefined) this.qa[ci] = Number(q);
    const c = clean(criticalRaw).toLowerCase();
    if (c) this.crit[ci] = c === "true" || c === "yes" || c === "1" || c === "y" ? 1 : (this.crit[ci] || 0);
  }
  setCounts(ci, pi, cell) {
    this.hasCounts = true;
    const code = cell.f > 0 ? FAIL : cell.p > 0 ? PASS : cell.n > 0 ? NA : NULL;
    this.setCode(0, ci, pi, code);
    let sub = this.sub[ci];
    if (!sub || sub.length <= pi * 3 + 2) {
      const g = new Uint16Array(Math.max(48, (pi + 1) * 6));
      if (sub) g.set(sub);
      this.sub[ci] = sub = g;
    }
    sub[pi * 3] = Math.min(65535, sub[pi * 3] + cell.p);
    sub[pi * 3 + 1] = Math.min(65535, sub[pi * 3 + 1] + cell.f);
    sub[pi * 3 + 2] = Math.min(65535, sub[pi * 3 + 2] + cell.n);
    if (cell.score !== null) {
      let sc = this.score[ci];
      if (!sc || sc.length <= pi) {
        const g = new Float32Array(Math.max(16, (pi + 1) * 2)).fill(NaN);
        if (sc) g.set(sc);
        this.score[ci] = sc = g;
      }
      if (isNaN(sc[pi])) sc[pi] = cell.score;
    }
  }
  call(key, attrs) {
    let idx = this.callIndex.get(key);
    if (idx === undefined) {
      idx = this.calls.id.length;
      this.callIndex.set(key, idx);
      this.calls.id.push(attrs.id);
      this.calls.date.push(attrs.date || null);
      this.calls.agent.push(attrs.agent || "");
      this.calls.template.push(attrs.template || "");
      this.calls.auditor.push(attrs.auditor || "");
    } else {
      for (const k of ["date", "agent", "template", "auditor"]) if (!this.calls[k][idx] && attrs[k]) this.calls[k][idx] = attrs[k];
    }
    return idx;
  }
  param(name, sub) {
    let idx = this.paramIndex.get(name);
    if (idx === undefined) {
      idx = this.params.length;
      this.paramIndex.set(name, idx);
      this.params.push({ name, subs: new Set() });
    }
    if (sub) this.params[idx].subs.add(sub);
    return idx;
  }
  set(sourceIdx, callIdx, paramIdx, raw) {
    const code = verdictCode(raw);
    const s = clean(raw);
    if (code === NULL && s && !NULL_WORDS.has(s.toLowerCase())) this.unmapped.set(s, (this.unmapped.get(s) || 0) + 1);
    this.setCode(sourceIdx, callIdx, paramIdx, code);
  }
  setCode(sourceIdx, callIdx, paramIdx, code) {
    const list = this.rows[sourceIdx];
    let row = list[callIdx];
    if (!row || row.length <= paramIdx) {
      const grown = new Uint8Array(Math.max(16, (paramIdx + 1) * 2));
      if (row) grown.set(row);
      list[callIdx] = row = grown;
    }
    const prev = row[paramIdx];
    row[paramIdx] = (prev === 0 ? code : combine(prev - 1, code)) + 1;
  }
  finish(meta) {
    const nCalls = this.calls.id.length, nParams = this.params.length;
    if (nParams > 65535) throw new Error("Too many parameters");
    if (nCalls * nParams * this.sources.length > LIMITS.maxCells) throw new Error(`The dump is too large to analyse (${nCalls} calls x ${nParams} parameters)`);
    // Dense matrix: 255 = parameter not present for that call (excluded from its counts)
    const verdicts = this.rows.map(list => {
      const arr = new Uint8Array(nCalls * nParams).fill(255);
      for (let ci = 0; ci < nCalls; ci++) {
        const row = list[ci];
        if (!row) continue;
        const base = ci * nParams;
        for (let p = 0; p < Math.min(row.length, nParams); p++) if (row[p]) arr[base + p] = row[p] - 1;
      }
      return arr;
    });
    this.rows = null;
    let extras = null;
    if (this.hasCounts || this.qa.length || this.crit.length) {
      const subCounts = new Uint16Array(nCalls * nParams * 3);
      const scores = new Float32Array(nCalls * nParams).fill(NaN);
      const qaScores = new Float32Array(nCalls).fill(NaN);
      const critical = new Uint8Array(nCalls).fill(255);
      for (let ci = 0; ci < nCalls; ci++) {
        const sub = this.sub[ci], sc = this.score[ci];
        if (sub) subCounts.set(sub.subarray(0, Math.min(sub.length, nParams * 3)), ci * nParams * 3);
        if (sc) scores.set(sc.subarray(0, Math.min(sc.length, nParams)), ci * nParams);
        if (this.qa[ci] !== undefined) qaScores[ci] = this.qa[ci];
        if (this.crit[ci] !== undefined) critical[ci] = this.crit[ci];
      }
      extras = { hasCounts: this.hasCounts, subCounts, scores, qaScores, critical };
    }
    this.sub = this.score = this.qa = this.crit = null;
    return {
      extras,
      layout: meta.layout,
      sources: this.sources,
      parameters: this.params.map(p => ({ name: p.name, subParameters: [...p.subs] })),
      calls: this.calls,
      verdicts,
      meta: {
        ...meta,
        calls: nCalls,
        parameters: nParams,
        rowsUsed: this.rowsUsed,
        subRollups: this.params.filter(p => p.subs.size).length,
        unmappedValues: [...this.unmapped.entries()].sort((a, b) => b[1] - a[1]).slice(0, 20).map(([value, count]) => ({ value, count })),
        dateRange: (() => {
          const ds = this.calls.date.filter(Boolean).sort();
          return ds.length ? { from: ds[0], to: ds[ds.length - 1] } : null;
        })(),
        undatedCalls: this.calls.date.filter(d => !d).length
      }
    };
  }
}

// ---------------------------------------------------------------------------
// Layout readers
// ---------------------------------------------------------------------------
function isAuditLayout(rows) {
  const r1 = (rows[1] || []).map(v => clean(v).toLowerCase());
  return r1.some(v => v.includes("auto") && v.includes("qa")) && r1.some(v => v.includes("manual") && v.includes("qa"));
}

function readAudit(rows, opts) {
  const parsed = parseRows(rows, { segmentId: "dump", today: opts.today });
  if (!parsed || !parsed.calls.length) throw new Error("No audit rows found in this tab");
  const b = new Builder(["auto", "manual"]);
  for (const c of parsed.calls) {
    b.rowsUsed++;
    const ci = b.call(c.id, { id: c.id, date: c.date, auditor: c.auditor });
    for (const [name, v] of Object.entries(c.params)) {
      const pi = b.param(name, null);
      b.set(0, ci, pi, v.autoRaw !== undefined ? v.autoRaw : ({ P: "pass", F: "fail", N: "na", "": "" })[v.auto]);
      b.set(1, ci, pi, v.manualRaw !== undefined ? v.manualRaw : ({ P: "pass", F: "fail", N: "na", "": "" })[v.manual]);
    }
  }
  for (const p of parsed.parameters) b.param(p.name, null); // keep parameters with no verdicts at all
  return b.finish({ layout: "audit", headerRow: 1, columns: { id: "Call ID", date: "Date", auditor: "QA Name" }, warnings: [] });
}

function readTable(rows, opts) {
  const h = findHeaderRow(rows);
  const headersRaw = (rows[h] || []).map(clean);
  const width = Math.min(LIMITS.maxColumns, Math.max(...rows.slice(h, h + 50).map(r => (r ? r.length : 0))));
  const headers = Array.from({ length: width }, (_, i) => (headersRaw[i] || `Column ${i + 1}`));
  const lower = headers.map(s => s.toLowerCase());
  const prof = profileColumns(rows, h, width);
  const taken = new Set();
  const col = {};
  for (const role of ["id", "date", "agent", "auditor", "template", "qaScore", "critical"]) {
    col[role] = pickRole(lower, role, taken, prof);
    if (col[role] !== -1) taken.add(col[role]);
  }
  const warnings = [];
  const dataRows = rows.slice(h + 1);
  if (dataRows.length > LIMITS.maxRows) throw new Error(`The dump has ${dataRows.length} rows; the limit is ${LIMITS.maxRows}`);

  const attrsOf = r => ({
    id: col.id !== -1 ? clean(r[col.id]) : "",
    date: col.date !== -1 ? parseDumpDate(r[col.date], opts.today) : null,
    agent: col.agent !== -1 ? clean(r[col.agent]) : "",
    auditor: col.auditor !== -1 ? clean(r[col.auditor]) : "",
    template: col.template !== -1 ? clean(r[col.template]) : ""
  });
  const callKey = (a, i) => a.id || `row ${i + h + 2}`;
  if (col.id === -1) warnings.push("No call ID column found: each row is treated as a separate call.");
  if (col.date === -1) warnings.push("No date or evaluated_at column found: date filters and date views are off.");

  // ---- long layout -------------------------------------------------------
  const paramCol = lower.findIndex((s, i) => !taken.has(i) && /^(param(eter)?s?([\s_-]*name)?|question|criteria|criterion|attribute|check[\s_-]*name)$/.test(s));
  if (paramCol !== -1) {
    const subCol = lower.findIndex((s, i) => i !== paramCol && /sub[\s_-]*(param(eter)?|question|criteria|check)/.test(s));
    const verdictCol = lower.findIndex((s, i) => i !== paramCol && i !== subCol && !taken.has(i) && /(result|verdict|status|outcome|answer|value|decision|rating)/.test(s) && prof[i].nonEmpty && prof[i].verdict / prof[i].nonEmpty >= 0.6);
    if (verdictCol !== -1) {
      const b = new Builder(["dump"]);
      dataRows.forEach((r, i) => {
        if (!r) return;
        const name = clean(r[paramCol]);
        if (!name) return;
        b.rowsUsed++;
        const a = attrsOf(r);
        const ci = b.call(callKey(a, i), { ...a, id: a.id || callKey(a, i) });
        const sub = subCol !== -1 ? clean(r[subCol]) : null;
        const split = sub ? { param: name, sub } : splitSub(name, opts.subSeparator);
        b.set(0, ci, b.param(split.param, split.sub), r[verdictCol]);
      });
      return b.finish({ layout: "long", headerRow: h, columns: namedColumns(headers, { ...col, parameter: paramCol, subParameter: subCol, verdict: verdictCol }), warnings });
    }
  }

  // ---- wide and json layouts --------------------------------------------
  const paramCols = [], jsonCols = [], countCols = [];
  for (let c = 0; c < width; c++) {
    if (taken.has(c) || !prof[c].nonEmpty) continue;
    if (prof[c].counts / prof[c].nonEmpty >= 0.5) countCols.push(c);
    else if (prof[c].json / prof[c].nonEmpty >= 0.5) jsonCols.push(c);
    else if (prof[c].real > 0 && prof[c].verdict / prof[c].nonEmpty >= 0.5) paramCols.push(c);
  }
  if (!paramCols.length && !jsonCols.length && !countCols.length) {
    throw new Error("Could not find any parameter columns with Pass / Fail / NA values. Check that the first row holds the column names.");
  }
  const b = new Builder(["dump"]);
  const colParam = paramCols.map(c => {
    const s = splitSub(headers[c], opts.subSeparator);
    return { c, idx: b.param(s.param, s.sub) };
  });
  const cntParam = countCols.map(c => ({ c, idx: b.param(headers[c].replace(/\s+/g, " ").trim(), null) }));
  let badJson = 0;
  dataRows.forEach((r, i) => {
    if (!r || !r.some(v => clean(v))) return;
    b.rowsUsed++;
    const a = attrsOf(r);
    const ci = b.call(callKey(a, i), { ...a, id: a.id || callKey(a, i) });
    for (const { c, idx } of colParam) b.set(0, ci, idx, r[c]);
    for (const { c, idx } of cntParam) {
      const v = r[c];
      if (!clean(v)) continue; // parameter not part of this call
      const cell = parseCountCell(v);
      if (cell) b.setCounts(ci, idx, cell); else b.set(0, ci, idx, v);
    }
    if (col.qaScore !== -1 || col.critical !== -1) b.callExtras(ci, col.qaScore !== -1 ? r[col.qaScore] : "", col.critical !== -1 ? r[col.critical] : "");
    for (const c of jsonCols) {
      const raw = clean(r[c]);
      if (!raw) continue;
      let obj;
      try { obj = JSON.parse(raw); } catch (e) { badJson++; continue; }
      const out = [];
      walkJson(obj, [], out);
      for (const [path, v] of out) {
        const param = String(path[0]).trim();
        const sub = path.length > 1 ? path.slice(1).join(" > ") : null;
        b.set(0, ci, b.param(param, sub), typeof v === "boolean" ? (v ? "pass" : "fail") : v);
      }
    }
  });
  if (badJson) warnings.push(`${badJson} JSON cell(s) could not be read and were skipped.`);
  const layout = countCols.length ? "export" : jsonCols.length ? (paramCols.length ? "wide+json" : "json") : "wide";
  return b.finish({ layout, headerRow: h, columns: namedColumns(headers, col), jsonColumns: jsonCols.map(c => headers[c]), warnings });
}

function namedColumns(headers, col) {
  const out = {};
  for (const [k, v] of Object.entries(col)) if (v !== -1 && v !== undefined) out[k] = headers[v];
  return out;
}

function analyzeRows(rows, opts = {}) {
  if (!Array.isArray(rows) || rows.length < 2) throw new Error("The file has no data rows");
  const t0 = Date.now();
  const result = isAuditLayout(rows) ? readAudit(rows, opts) : readTable(rows, opts);
  result.meta.analyzeMs = Date.now() - t0;
  return result;
}

// ---------------------------------------------------------------------------
// Summaries
// ---------------------------------------------------------------------------
const pct = (n, d) => (d > 0 ? Math.round((n / d) * 10000) / 100 : null);

function rowStats(p, f, n, z) {
  const evaluated = p + f + n;
  return {
    pass: p, fail: f, na: n, null: z, evaluated, total: evaluated + z,
    passPct: pct(p, evaluated), failPct: pct(f, evaluated), naPct: pct(n, evaluated),
    nullPct: pct(z, evaluated + z),
    passRateExNa: pct(p, p + f)
  };
}

const GROUPERS = {
  day: (a, i) => a.calls.date[i] || "Undated",
  week: (a, i) => { const d = a.calls.date[i]; return d ? `${d.slice(0, 7)} ${weekOfMonth(Number(d.slice(8, 10)))}` : "Undated"; },
  month: (a, i) => (a.calls.date[i] ? a.calls.date[i].slice(0, 7) : "Undated"),
  agent: (a, i) => a.calls.agent[i] || "Unknown",
  auditor: (a, i) => a.calls.auditor[i] || "Unknown",
  template: (a, i) => a.calls.template[i] || "Unknown"
};

function summarize(a, q = {}) {
  const t0 = Date.now();
  const sIdx = Math.max(0, a.sources.indexOf(q.source || a.sources[0]));
  const V = a.verdicts[sIdx];
  const nP = a.parameters.length;
  const from = q.from || null, to = q.to || null;
  const agent = q.agent || null, template = q.template || null;
  const grouper = q.groupBy && GROUPERS[q.groupBy] ? GROUPERS[q.groupBy] : null;

  const counts = new Uint32Array(nP * 4);
  const groups = new Map();
  let callsInScope = 0;
  const X = a.extras && sIdx === 0 ? a.extras : null;
  const checks = X && X.hasCounts ? new Float64Array(nP * 3) : null;
  const scoreSum = X && X.hasCounts ? new Float64Array(nP) : null, scoreN = X && X.hasCounts ? new Uint32Array(nP) : null;
  let qaSum = 0, qaN = 0, critYes = 0, critKnown = 0;
  for (let i = 0; i < a.calls.id.length; i++) {
    const d = a.calls.date[i];
    if ((from || to) && (!d || (from && d < from) || (to && d > to))) continue;
    if (agent && a.calls.agent[i] !== agent) continue;
    if (template && a.calls.template[i] !== template) continue;
    callsInScope++;
    let g = null;
    if (grouper) {
      const key = grouper(a, i);
      g = groups.get(key);
      if (!g) {
        if (groups.size >= LIMITS.maxGroups) continue;
        g = { key, calls: 0, counts: new Uint32Array(nP * 4), qaSum: 0, qaN: 0, critYes: 0, critKnown: 0 };
        groups.set(key, g);
      }
      g.calls++;
    }
    const base = i * nP;
    for (let p = 0; p < nP; p++) {
      const code = V[base + p];
      if (code === 255) continue;
      counts[p * 4 + code]++;
      if (g) g.counts[p * 4 + code]++;
    }
    if (X) {
      const q = X.qaScores[i];
      if (!isNaN(q)) { qaSum += q; qaN++; if (g) { g.qaSum += q; g.qaN++; } }
      const c = X.critical[i];
      if (c !== 255) { critKnown++; critYes += c; if (g) { g.critKnown++; g.critYes += c; } }
      if (checks) {
        const sb = i * nP * 3;
        for (let p = 0; p < nP; p++) {
          checks[p * 3] += X.subCounts[sb + p * 3];
          checks[p * 3 + 1] += X.subCounts[sb + p * 3 + 1];
          checks[p * 3 + 2] += X.subCounts[sb + p * 3 + 2];
          const sc = X.scores[base + p];
          if (!isNaN(sc)) { scoreSum[p] += sc; scoreN[p]++; }
        }
      }
    }
  }

  const checkStats = (cp, cf, cn) => ({ pass: cp, fail: cf, na: cn, total: cp + cf + cn, passPct: pct(cp, cp + cf + cn), failPct: pct(cf, cp + cf + cn), naPct: pct(cn, cp + cf + cn), passRateExNa: pct(cp, cp + cf) });
  const parameters = a.parameters.map((p, i) => {
    const row = {
      name: p.name,
      subParameters: p.subParameters.length,
      ...rowStats(counts[i * 4 + PASS], counts[i * 4 + FAIL], counts[i * 4 + NA], counts[i * 4 + NULL])
    };
    if (checks) {
      row.checks = checkStats(checks[i * 3], checks[i * 3 + 1], checks[i * 3 + 2]);
      row.avgScore = scoreN[i] ? Math.round((scoreSum[i] / scoreN[i]) * 100) / 100 : null;
    }
    return row;
  });
  const tot = [PASS, FAIL, NA, NULL].map(c => parameters.reduce((s, _, i) => s + counts[i * 4 + c], 0));
  const out = {
    source: a.sources[sIdx],
    filters: { from, to, agent, template, groupBy: grouper ? q.groupBy : null },
    calls: callsInScope,
    totals: rowStats(tot[0], tot[1], tot[2], tot[3]),
    parameters
  };
  if (checks) {
    let cp = 0, cf = 0, cn = 0;
    for (let p = 0; p < nP; p++) { cp += checks[p * 3]; cf += checks[p * 3 + 1]; cn += checks[p * 3 + 2]; }
    out.totals.checks = checkStats(cp, cf, cn);
  }
  if (X) {
    out.callLevel = {
      avgQaScore: qaN ? Math.round((qaSum / qaN) * 100) / 100 : null,
      criticalFails: critKnown ? critYes : null,
      criticalFailPct: pct(critYes, critKnown)
    };
  }
  if (grouper) {
    out.groups = [...groups.values()]
      .sort((x, y) => String(x.key).localeCompare(String(y.key)))
      .map(g => {
        const gp = [PASS, FAIL, NA, NULL].map(c => { let s = 0; for (let p = 0; p < nP; p++) s += g.counts[p * 4 + c]; return s; });
        return {
          key: g.key,
          calls: g.calls,
          totals: rowStats(gp[0], gp[1], gp[2], gp[3]),
          avgQaScore: g.qaN ? Math.round((g.qaSum / g.qaN) * 100) / 100 : null,
          criticalFailPct: pct(g.critYes, g.critKnown),
          // per parameter [pass, fail, na, null]
          byParameter: a.parameters.map((_, p) => [g.counts[p * 4 + PASS], g.counts[p * 4 + FAIL], g.counts[p * 4 + NA], g.counts[p * 4 + NULL]])
        };
      });
  }
  out.summarizeMs = Date.now() - t0;
  return out;
}

function facets(a) {
  const uniq = arr => [...new Set(arr.filter(Boolean))].sort().slice(0, 500);
  return { agents: uniq(a.calls.agent), templates: uniq(a.calls.template), auditors: uniq(a.calls.auditor) };
}

function toCsv(summary) {
  const q = v => (/[",\n]/.test(String(v)) ? `"${String(v).replace(/"/g, '""')}"` : String(v));
  const hasChecks = !!summary.totals.checks;
  const head = ["Parameter", "Sub-parameters rolled up", "Pass", "Fail", "NA", "Null", "Evaluated", "Pass %", "Fail %", "NA %", "Null %", "Pass rate excluding NA %"];
  if (hasChecks) head.push("Average score", "Checks Pass", "Checks Fail", "Checks NA", "Checks Pass %", "Checks Fail %", "Checks NA %");
  const line = r => {
    const base = [r.name, r.subParameters, r.pass, r.fail, r.na, r.null, r.evaluated, r.passPct ?? "", r.failPct ?? "", r.naPct ?? "", r.nullPct ?? "", r.passRateExNa ?? ""];
    if (hasChecks) { const c = r.checks || {}; base.push(r.avgScore ?? "", c.pass ?? "", c.fail ?? "", c.na ?? "", c.passPct ?? "", c.failPct ?? "", c.naPct ?? ""); }
    return base;
  };
  const rows = [head, ...summary.parameters.map(line), ["All parameters", "", ...line({ name: "", subParameters: "", ...summary.totals }).slice(2)]];
  return rows.map(r => r.map(v => q(v === null || v === undefined ? "" : v)).join(",")).join("\r\n");
}

module.exports = { analyzeRows, summarize, facets, toCsv, parseDumpDate, walkJson, splitSub, LIMITS, CODES: { NULL, PASS, FAIL, NA } };
