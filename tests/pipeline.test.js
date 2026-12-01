const fs = require("fs");
const os = require("os");
const path = require("path");
process.env.DATA_DIR = process.env.DATA_DIR || fs.mkdtempSync(path.join(os.tmpdir(), "qa-test-"));
const test = require("node:test");
const assert = require("node:assert/strict");
const PipelineService = require("../server/pipelineService");
const { metricStatus } = PipelineService;

// Builds a fake parsed segment: spec is a list of [date, auditor, auto, manual, count]
function segment(spec, param = "Pace/Rushing") {
  const calls = [];
  let n = 0;
  for (const [date, auditor, auto, manual, count] of spec) {
    for (let i = 0; i < count; i++) {
      calls.push({ id: `c${n++}`, date, auditor, params: { [param]: { auto, manual, error: false } } });
    }
  }
  return { id: "seg", name: "Seg", sheetName: "Tab", parameters: [{ id: "p_1", name: param }], calls, issues: {} };
}
function run(seg, config = {}) {
  const ds = { dataVersion: Math.random(), getSegment: () => seg };
  return new PipelineService(ds).runPipeline("seg", { config });
}

test("Pace/Rushing November baseline: 15 / 224 / 25 / 6", () => {
  const r = run(segment([
    ["2026-11-03", "A", "P", "P", 15], ["2026-11-03", "A", "F", "F", 224],
    ["2026-11-03", "A", "F", "P", 25], ["2026-11-03", "A", "P", "F", 6], ["2026-11-03", "A", "N", "F", 2]
  ]));
  const m = r.agg_month.find(x => x.month_key === "2026-11");
  assert.equal(m.true_pass, 15);
  assert.equal(m.true_fail, 224);
  assert.equal(m.false_fail, 25);
  assert.equal(m.false_pass, 6);
  assert.equal(m.recall, 0.375);
  assert.equal(m.specificity, 0.9739);
  assert.equal(m.recall_flag, 1);
  assert.equal(m.specificity_flag, 0);
});

test("weeks add up to the month and follow the day split", () => {
  const r = run(segment([["2026-11-07", "A", "P", "P", 3], ["2026-11-08", "A", "P", "P", 4], ["2026-11-22", "A", "F", "P", 5]]));
  const weeks = r.agg_week.filter(w => w.month_key === "2026-11");
  assert.deepEqual(weeks.map(w => w.week_of_month).sort(), ["Week 1", "Week 2", "Week 4"]);
  assert.equal(weeks.reduce((s, w) => s + w.true_pass, 0), r.agg_month[0].true_pass);
});

test("months are year aware and roll forward (December is included)", () => {
  const r = run(segment([["2026-09-02", "A", "P", "P", 1], ["2026-10-02", "A", "P", "P", 1], ["2026-11-02", "A", "P", "P", 1], ["2026-12-01", "A", "P", "P", 1]]));
  assert.deepEqual(r.configured_months.map(m => m.key), ["2026-10", "2026-11", "2026-12"]);
  assert.deepEqual(r.run_meta.months, ["Oct '26", "Nov '26", "Dec '26"]);
});

test("status rules", () => {
  const j = flags => flags.map(f => ({ flag: f, rate: 0.5 }));
  assert.equal(metricStatus(j([1, 1]), 100, 30), "Chronic");
  assert.equal(metricStatus(j([1, 0, 0]), 100, 30), "Improving");
  assert.equal(metricStatus(j([0, 0, 1]), 100, 30), "Regressing");
  assert.equal(metricStatus(j([0, 1, 0]), 100, 30), "Intermittent");
  assert.equal(metricStatus(j([0, 0]), 100, 30), "Stable");
  assert.equal(metricStatus(j([1, 1]), 20, 30), "Low sample");
  assert.equal(metricStatus([], 100, 30), "Low sample");
});

test("over-corrected triggers at exactly +5pp recall and -20pp specificity", () => {
  // Oct: recall 90% (90/100), spec 90% (45/50). Nov: recall 95% (95/100), spec 70% (35/50)
  const r = run(segment([
    ["2026-10-02", "A", "P", "P", 90], ["2026-10-02", "A", "F", "P", 10], ["2026-10-02", "A", "F", "F", 45], ["2026-10-02", "A", "P", "F", 5],
    ["2026-11-02", "A", "P", "P", 95], ["2026-11-02", "A", "F", "P", 5], ["2026-11-02", "A", "F", "F", 35], ["2026-11-02", "A", "P", "F", 15]
  ]));
  assert.equal(r.param_status[0].overall_status, "Over-corrected");
});

test("auditor concentration share never exceeds 100% and uses one metric", () => {
  // Recall errors: auditor B holds 18 of 20 false fails while doing 30% of pass-side audits
  const r = run(segment([
    ["2026-10-02", "A", "P", "P", 70], ["2026-10-02", "A", "F", "P", 2],
    ["2026-10-09", "B", "P", "P", 12], ["2026-10-09", "B", "F", "P", 18],
    ["2026-11-02", "A", "P", "P", 70], ["2026-11-02", "B", "F", "P", 20],
    ["2026-11-02", "C", "P", "F", 40], ["2026-11-02", "C", "F", "F", 10]
  ]));
  const shares = r.failures.flatMap(f => [...f.observation.matchAll(/(\d+)% of/g)].map(m => Number(m[1])));
  assert.ok(shares.length > 0, "expected an auditor note");
  assert.ok(shares.every(s => s <= 100), `shares ${shares}`);
  const recall = r.failures.find(f => f.metric === "Recall");
  assert.match(recall.observation, /Auditor concentration: B/);
});

test("rows without a date are excluded from the tables, not misfiled", () => {
  const seg = segment([["2026-11-02", "A", "P", "P", 3]]);
  seg.calls.push({ id: "x", date: null, auditor: "A", params: { "Pace/Rushing": { auto: "F", manual: "P", error: false } } });
  const r = run(seg);
  assert.equal(r.agg_month[0].false_fail, 0);
});

test("config validation rejects bad values", () => {
  const ps = new PipelineService({ dataVersion: 1, getSegment: () => null });
  assert.throws(() => ps.saveConfig({ recall_threshold: 5 }), /between/);
  assert.throws(() => ps.saveConfig({ week_floor_pass_side: "abc" }), /between/);
});
