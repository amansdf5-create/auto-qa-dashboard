const test = require("node:test");
const assert = require("node:assert/strict");
const { parseCsv } = require("../server/dump/csv");
const { analyzeRows, summarize, toCsv, parseDumpDate } = require("../server/dump/engine");

const today = new Date("2026-12-01T06:00:00Z");
const run = (csv, q = {}, opts = {}) => {
  const a = analyzeRows(parseCsv(csv), { today, ...opts });
  return { a, s: summarize(a, q), p: name => summarize(a, q).parameters.find(x => x.name === name) };
};

test("CSV parser: quotes, escaped quotes, commas and newlines inside quotes, CRLF, BOM, tabs", () => {
  assert.deepEqual(parseCsv('﻿a,b\r\n"x, y","he said ""hi"""\r\n"multi\nline",2\r\n'), [["a", "b"], ["x, y", 'he said "hi"'], ["multi\nline", "2"]]);
  assert.deepEqual(parseCsv("a\tb\n1\t2\n"), [["a", "b"], ["1", "2"]]);
  assert.deepEqual(parseCsv("a;b\n1;2"), [["a", "b"], ["1", "2"]]);
});

test("wide layout: sub-parameters roll up (any fail, else any pass, else NA, else Null)", () => {
  const { a, p } = run([
    "call_id,evaluated_at,agent_name,Opening > Greeting,Opening > Name,Tone",
    "1,2026-11-28 10:00,Asha,Pass,Fail,Pass",
    "2,2026-11-28 11:00,Asha,Pass,NA,Fail",
    "3,2026-11-29 11:00,Ravi,NA,NA,NA",
    "4,2026-11-29 11:00,Ravi,,,Language issue"
  ].join("\n"));
  assert.equal(a.layout, "wide");
  assert.deepEqual(a.parameters.find(x => x.name === "Opening").subParameters, ["Greeting", "Name"]);
  const o = p("Opening");
  assert.deepEqual([o.pass, o.fail, o.na, o.null], [1, 1, 1, 1]);
  assert.equal(o.passPct, 33.33);
  assert.equal(o.nullPct, 25);
  assert.equal(o.passRateExNa, 50);
  const t = p("Tone");
  assert.deepEqual([t.pass, t.fail, t.na, t.null], [1, 1, 1, 1]);
  assert.deepEqual(a.meta.unmappedValues, [{ value: "Language issue", count: 1 }]);
});

test("verdict spellings follow the Traya spec", () => {
  const { p } = run("call_id,X\n1,Paas\n2,fai\n3,n/a\n4,PASS (variable)\n5,fsil\n6,ma\n7,pace\n8,null");
  const x = p("X");
  assert.deepEqual([x.pass, x.fail, x.na, x.null], [3, 2, 2, 1]);
});

test("long layout with a sub_parameter column", () => {
  const { a, p } = run([
    "call_id,parameter,sub_parameter,result,evaluated_at",
    "A,Opening,Greeting,PASS,2026-11-28", "A,Opening,Name,FAIL,2026-11-28", "A,Tone,,PASS,2026-11-28",
    "B,Opening,Greeting,NA,2026-11-27", "B,Opening,Name,NA,2026-11-27", "B,Tone,,NULL,2026-11-27"
  ].join("\n"));
  assert.equal(a.layout, "long");
  assert.equal(a.meta.calls, 2);
  assert.deepEqual([p("Opening").fail, p("Opening").na], [1, 1]);
  assert.deepEqual([p("Tone").pass, p("Tone").null], [1, 1]);
});

test("JSON output columns (one per Static) are expanded and rolled up", () => {
  const j1 = JSON.stringify({ parameters: [{ name: "Opening", verdict: "PASS", reason: "ok", sub_parameters: [{ name: "Greeting", verdict: "PASS" }, { name: "Name", verdict: "FAIL" }] }, { name: "Tone", verdict: "NA" }] });
  const j2 = JSON.stringify({ Probing: { result: "Pass", evidence: "fail later" }, Closing: { result: "Fail" } });
  const q = s => `"${s.replace(/"/g, '""')}"`;
  const { a, p } = run(`call_id,evaluated_at,static_1,static_2\nX,2026-11-26,${q(j1)},${q(j2)}\n`);
  assert.equal(a.layout, "json");
  assert.deepEqual(a.parameters.find(x => x.name === "Opening").subParameters, ["Greeting", "Name"]);
  assert.equal(p("Opening").fail, 1);
  assert.equal(p("Tone").na, 1);
  assert.equal(p("Probing").pass, 1); // "fail later" in evidence is ignored
  assert.equal(p("Closing").fail, 1);
});

test("audit-sheet layout gives Auto QA and Manual QA as separate sources", () => {
  const rows = [
    ["Date", "Call ID", "QA Name", "Pace/Rushing", null, null],
    [null, null, null, "Auto QA Status", "Manual QA Status", "Transcript Error"],
    [46331, "d1-vce-1", "A", "Fail", "Pass", "No"],
    [46331, "d1-vce-2", "A", "Pass", "Pass", "No"],
    [46332, "d1-vce-2", "A", "Fail", "Fail", "No"] // same call on a second row: rolls up to Fail
  ];
  const a = analyzeRows(rows, { today });
  assert.equal(a.layout, "audit");
  assert.deepEqual(a.sources, ["auto", "manual"]);
  const auto = summarize(a, { source: "auto" }).parameters[0];
  const manual = summarize(a, { source: "manual" }).parameters[0];
  assert.deepEqual([auto.pass, auto.fail], [0, 2]);
  assert.deepEqual([manual.pass, manual.fail], [1, 1]);
});

test("filters and breakdowns", () => {
  const { a } = run([
    "call_id,evaluated_at,agent,template,P1",
    "1,2026-11-03,Asha,O1,Pass", "2,2026-11-10,Asha,O1,Fail", "3,2026-11-24,Ravi,O2,Pass", "4,2026-10-30,Ravi,O2,NA"
  ].join("\n"));
  assert.equal(summarize(a, { from: "2026-11-01", to: "2026-11-30" }).calls, 3);
  assert.equal(summarize(a, { agent: "Ravi" }).calls, 2);
  assert.equal(summarize(a, { template: "O1" }).parameters[0].fail, 1);
  const weeks = summarize(a, { groupBy: "week" }).groups.map(g => g.key);
  assert.deepEqual(weeks, ["2026-10 Week 4", "2026-11 Week 1", "2026-11 Week 2", "2026-11 Week 4"]);
  const byAgent = summarize(a, { groupBy: "agent" }).groups;
  assert.deepEqual(byAgent.map(g => [g.key, g.calls, g.byParameter[0]]), [["Asha", 2, [1, 1, 0, 0]], ["Ravi", 2, [1, 0, 1, 0]]]);
});

test("evaluated_at with a time zone is counted on the India date", () => {
  assert.equal(parseDumpDate("2026-11-30T20:00:00Z", today), "2026-12-01");
  assert.equal(parseDumpDate("2026-11-30 20:00:00", today), "2026-11-30");
  assert.equal(parseDumpDate("30/11/2026", today), "2026-11-30");
});

test("explicit sub-parameter separator", () => {
  const { a } = run("call_id,Opening - Greeting,Opening - Name\n1,Pass,Fail", {}, { subSeparator: " - " });
  assert.equal(a.parameters.length, 1);
  assert.equal(summarize(a).parameters[0].fail, 1);
});

test("no parameter columns gives a clear error", () => {
  assert.throws(() => run("name,city\nA,Pune\nB,Delhi"), /Could not find any parameter columns/);
});

test("CSV export has a header, one line per parameter and a total line", () => {
  const { s } = run("call_id,P1,P2\n1,Pass,Fail\n2,Fail,NA");
  const lines = toCsv(s).split("\r\n");
  assert.equal(lines.length, 4);
  assert.match(lines[0], /^Parameter,Sub-parameters rolled up,Pass,Fail,NA,Null/);
  assert.match(lines[3], /^All parameters,/);
});

test("Auto QA export: score / P / F / NA cells, JS date strings, group_code, qa_score, critical fail", () => {
  const head = "evaluation_id,call_id,agent_name,agent_email,customer_name,group_code,call_start_date,call_duration,evaluated_at,qa_score,is_critical_fail,status,Call Opening,Objection Handling,Progress Update - Weight";
  const rows = [
    `e1,vce-1,Asha,a@x,C1,O3_MALE_PROBEG,Sun Nov 08 2026 00:00:00 GMT+0000 (Coordinated Universal Time),00:06:08,Sun Nov 29 2026 17:05:04 GMT+0000 (Coordinated Universal Time),96.83,false,completed,2.00 / 5P / 0F / 0NA,4.00 / 2P / 0F / 25NA,`,
    `e2,vce-2,Asha,a@x,C2,O3_MALE_PROBEG,Sun Nov 08 2026 00:00:00 GMT+0000 (Coordinated Universal Time),00:05:00,Sun Nov 29 2026 20:00:00 GMT+0000 (Coordinated Universal Time),0.00,true,completed,0.00 / 4P / 1F / 0NA,0.00 / 0P / 2F / 12NA,0.00 / 0P / 0F / 0NA`,
    `e3,vce-3,Ravi,r@x,C3,O3_MALE_PROBEG,Mon Nov 02 2026 00:00:00 GMT+0000 (Coordinated Universal Time),00:04:00,Tue Nov 24 2026 18:06:53 GMT+0000 (Coordinated Universal Time),100.00,false,completed,null / 0P / 0F / 5NA,null / 0P / 0F / 27NA,`
  ];
  const a = analyzeRows(parseCsv([head, ...rows].join("\n")), { today });
  assert.equal(a.layout, "export");
  assert.deepEqual(a.meta.columns, { id: "call_id", date: "evaluated_at", agent: "agent_name", template: "group_code", qaScore: "qa_score", critical: "is_critical_fail" });
  assert.equal(a.parameters.length, 3); // qa_score, is_critical_fail, status are not parameters
  assert.deepEqual(a.calls.date, ["2026-11-29", "2026-11-30", "2026-11-24"]); // 20:00 UTC on 29 Nov is 30 Nov in India
  const s = summarize(a);
  const p = n => s.parameters.find(x => x.name === n);
  assert.deepEqual([p("Call Opening").pass, p("Call Opening").fail, p("Call Opening").na], [1, 1, 1]);
  assert.deepEqual(p("Call Opening").checks, { pass: 9, fail: 1, na: 5, total: 15, passPct: 60, failPct: 6.67, naPct: 33.33, passRateExNa: 90 });
  assert.equal(p("Call Opening").avgScore, 1);
  assert.deepEqual([p("Progress Update - Weight").null, p("Progress Update - Weight").evaluated], [1, 0]); // empty cells are not counted
  assert.deepEqual(s.callLevel, { avgQaScore: 65.61, criticalFails: 1, criticalFailPct: 33.33 });
  assert.equal(summarize(a, { template: "O3_MALE_PROBEG", groupBy: "agent" }).groups.length, 2);
});
