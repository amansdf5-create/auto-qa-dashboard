// Benchmarks the dump analyser engine on generated files (no server needed).
//   node scripts/bench-dump.js            -> table of timings and memory
//   node scripts/bench-dump.js --json     -> machine-readable output
// When the real xlsx package is installed it also measures .xlsx files of the same size.
const { parseCsv } = require("../server/dump/csv");
const { analyzeRows, summarize } = require("../server/dump/engine");

const VERDICTS = ["Pass", "Pass", "Pass", "Fail", "NA", "", "PASS", "fail", "N/A", "Language issue"];
const pick = i => VERDICTS[(i * 7919) % VERDICTS.length];
const AGENTS = Array.from({ length: 40 }, (_, i) => `Agent ${i + 1}`);

function wideCsv(calls, params, subs) {
  const head = ["call_id", "evaluated_at", "agent_name", "template"];
  for (let p = 0; p < params; p++) for (let s = 0; s < subs; s++) head.push(subs > 1 ? `Parameter ${p + 1} > Sub ${s + 1}` : `Parameter ${p + 1}`);
  const lines = [head.join(",")];
  for (let c = 0; c < calls; c++) {
    const row = [`d214-6a46-vce-${1000000 + c}`, `2026-11-${String(1 + (c % 30)).padStart(2, "0")} 1${c % 10}:00:00`, AGENTS[c % 40], c % 3 ? "O1_MALE" : "PC_MALE"];
    for (let k = 0; k < params * subs; k++) row.push(pick(c * 31 + k));
    lines.push(row.join(","));
  }
  return lines.join("\n");
}
function exportCsv(calls, params) {
  // Same shape as the Auto QA export (qa_export_summary): "score / nP / nF / nNA" per parameter
  const head = ["evaluation_id", "call_id", "agent_name", "agent_email", "customer_name", "group_code", "call_start_date", "call_duration", "evaluated_at", "qa_score", "is_critical_fail", "status"];
  for (let p = 0; p < params; p++) head.push(`Parameter ${p + 1}`);
  const lines = [head.join(",")];
  for (let c = 0; c < calls; c++) {
    const day = 1 + (c % 30);
    const d = `${["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"][day % 7]} Nov ${String(day).padStart(2, "0")} 2026`;
    const row = [`e${c}`, `vce-${c}`, AGENTS[c % 40], "a@x", "Customer", "O3_MALE_PROBEG", `${d} 00:00:00 GMT+0000 (Coordinated Universal Time)`, "00:06:08", `${d} 1${c % 10}:05:04 GMT+0000 (Coordinated Universal Time)`, (c % 100).toFixed(2), c % 4 ? "false" : "true", "completed"];
    for (let p = 0; p < params; p++) {
      const k = (c * 31 + p * 7) % 10;
      row.push(k < 6 ? `2.00 / ${1 + (k % 3)}P / 0F / 0NA` : k < 8 ? `0.00 / 1P / ${1 + (k % 2)}F / 0NA` : k < 9 ? `null / 0P / 0F / ${1 + (p % 5)}NA` : (p % 9 ? "0.00 / 0P / 0F / 0NA" : ""));
    }
    lines.push(row.join(","));
  }
  return lines.join("\n");
}
function longCsv(calls, params) {
  const lines = ["call_id,evaluated_at,agent_name,parameter,sub_parameter,result"];
  for (let c = 0; c < calls; c++) for (let p = 0; p < params; p++) {
    lines.push(`vce-${c},2026-11-${String(1 + (c % 30)).padStart(2, "0")},${AGENTS[c % 40]},Parameter ${p + 1},Sub ${1 + (p % 2)},${pick(c + p) || "NA"}`);
  }
  return lines.join("\n");
}
function jsonCsv(calls, params) {
  const lines = ["call_id,evaluated_at,output"];
  for (let c = 0; c < calls; c++) {
    const obj = { parameters: Array.from({ length: params }, (_, p) => ({ name: `Parameter ${p + 1}`, verdict: pick(c + p) || "NULL", reason: "Agent explained the regimen clearly.", sub_parameters: [{ name: "A", verdict: pick(c * 3 + p) || "NA" }] })) };
    lines.push(`vce-${c},2026-11-${String(1 + (c % 30)).padStart(2, "0")},"${JSON.stringify(obj).replace(/"/g, '""')}"`);
  }
  return lines.join("\n");
}

const time = fn => { const t = process.hrtime.bigint(); const r = fn(); return [r, Number(process.hrtime.bigint() - t) / 1e6]; };
const mb = n => (n / 1048576).toFixed(1);

function bench(name, text, xlsxRows) {
  if (global.gc) global.gc();
  const heap0 = process.memoryUsage().heapUsed;
  const [rows, parseMs] = time(() => parseCsv(text));
  const [a, analyzeMs] = time(() => analyzeRows(rows));
  const [, summarizeMs] = time(() => summarize(a, {}));
  const [, filterMs] = time(() => summarize(a, { from: "2026-11-08", to: "2026-11-21", agent: "Agent 3" }));
  const [, groupMs] = time(() => summarize(a, { groupBy: "agent" }));
  const [, weekMs] = time(() => summarize(a, { groupBy: "week" }));
  const heapPeak = process.memoryUsage().heapUsed - heap0;
  const out = { name, sizeMb: +mb(Buffer.byteLength(text)), rows: rows.length - 1, calls: a.meta.calls, parameters: a.meta.parameters, parseMs, analyzeMs, summarizeMs, filterMs, groupByAgentMs: groupMs, groupByWeekMs: weekMs, heapMb: +mb(heapPeak) };
  if (xlsxRows) {
    try {
      const XLSX = require("xlsx");
      const wb = XLSX.utils.book_new();
      XLSX.utils.book_append_sheet(wb, XLSX.utils.aoa_to_sheet(rows), "Dump");
      const buf = XLSX.write(wb, { type: "buffer", bookType: "xlsx" });
      const [, xMs] = time(() => XLSX.utils.sheet_to_json(XLSX.read(buf, { type: "buffer", dense: true }).Sheets.Dump, { header: 1, raw: true, defval: "" }));
      out.xlsxMb = +mb(buf.length);
      out.xlsxParseMs = xMs;
    } catch (e) {
      out.xlsxParseMs = null; // xlsx package not installed here
    }
  }
  return out;
}

const cases = [
  ["Auto QA export, 5,600 calls x 35 parameters (like qa_export_summary)", () => exportCsv(5600, 35), true],
  ["Auto QA export, 50,000 calls x 35 parameters", () => exportCsv(50000, 35), true],
  ["Wide, 1,000 calls x 40 parameters", () => wideCsv(1000, 40, 1), true],
  ["Wide, 10,000 calls x 40 parameters", () => wideCsv(10000, 40, 1), true],
  ["Wide, 10,000 calls x 20 parameters x 3 sub-parameters", () => wideCsv(10000, 20, 3), true],
  ["Wide, 50,000 calls x 40 parameters", () => wideCsv(50000, 40, 1), true],
  ["Wide, 100,000 calls x 40 parameters", () => wideCsv(100000, 40, 1), false],
  ["Long, 5,000 calls x 30 parameters (150,000 rows)", () => longCsv(5000, 30), false],
  ["JSON output, 5,000 calls x 20 parameters", () => jsonCsv(5000, 20), false]
];
const results = cases.map(([n, gen, x]) => bench(n, gen(), x));
if (process.argv.includes("--json")) console.log(JSON.stringify(results, null, 1));
else console.table(results.map(r => ({ case: r.name, "file MB": r.sizeMb, calls: r.calls, params: r.parameters, "parse ms": r.parseMs.toFixed(0), "analyse ms": r.analyzeMs.toFixed(0), "summary ms": r.summarizeMs.toFixed(1), "filter ms": r.filterMs.toFixed(1), "by agent ms": r.groupByAgentMs.toFixed(1), "heap MB": r.heapMb, "xlsx parse ms": r.xlsxParseMs === undefined ? "" : r.xlsxParseMs === null ? "n/a" : r.xlsxParseMs.toFixed(0) })));
