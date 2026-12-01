const test = require("node:test");
const assert = require("node:assert/strict");
const { parseRows } = require("../server/sheetParser");

const today = new Date("2026-12-01T06:00:00Z");

// Layout used by the audit tabs: row 1 parameter names, row 2 Auto QA / Manual QA sub-headers
function sheet(dataRows) {
  return [
    ["Date", "h", "QA Name", "Pace/Rushing", null, null, "Tone", null, null],
    [null, null, null, "Auto QA Status", "Manual QA Status", "Transcript Error", "Auto QA Status", "Manual QA Status", "Transcript Error"],
    ...dataRows
  ];
}

test("keeps single-parameter audits (row rule: at least one P, F or N)", () => {
  const r = parseRows(sheet([
    [46331, "d1-vce-1", "Asha", "Fail", "Fail", "No"],                    // only Pace audited
    [46331, "d1-vce-2", "Asha", null, null, null, "Pass", "Pass", "No"]   // only Tone audited
  ]), { segmentId: "t", today });
  assert.equal(r.calls.length, 2);
  assert.deepEqual(Object.keys(r.calls[0].params), ["Pace/Rushing"]);
});

test("skips rows that only hold text like 'Language issue' or '-'", () => {
  const r = parseRows(sheet([
    [46331, "d1-vce-3", "Asha", "Language Isssue ", "Language Isssue ", null, "-", "-"],
    [46331, "d1-vce-4", "Asha", "Incomplete call", null],
    [46331, "d1-vce-5", "Asha", "fail", "na"]
  ]), { segmentId: "t", today });
  assert.equal(r.calls.length, 1);
  assert.equal(r.issues.skippedNoVerdict, 2);
  assert.equal(r.issues.unmappedValues["Language Isssue"], 2);
  assert.equal(r.calls[0].params["Pace/Rushing"].manual, "N");
});

test("blank cells are blank, not NA", () => {
  const r = parseRows(sheet([[46331, "d1-vce-6", "Asha", "Pass", "Pass"]]), { segmentId: "t", today });
  assert.equal(r.calls[0].params.Tone, undefined);
});

test("finds the call ID column by content when its header is wrong", () => {
  const r = parseRows(sheet([
    [46331, "d214-6a46a2a2-vce-1", "A", "Pass", "Pass"],
    [46331, "d214-6a46a2a2-vce-2", "A", "Pass", "Pass"],
    [46331, "d214-6a46a2a2-vce-3", "A", "Pass", "Pass"]
  ]), { segmentId: "t", today });
  assert.equal(r.columns.callId, 1);
  assert.equal(r.calls.length, 3);
});

test("rows with unreadable dates are kept and reported", () => {
  const r = parseRows(sheet([[" Faketesting", "d1-vce-7", "A", "Pass", "Fail"]]), { segmentId: "t", today });
  assert.equal(r.calls.length, 1);
  assert.equal(r.calls[0].date, null);
  assert.equal(r.issues.unparsedDateCount, 1);
  assert.equal(r.calls[0].disagreements, 1);
});

test("counts duplicate call IDs and transcript errors", () => {
  const r = parseRows(sheet([
    [46331, "d1-vce-8", "A", "Pass", "Pass", "Yes"],
    [46332, "d1-vce-8", "A", null, null, null, "Fail", "Pass", "No"]
  ]), { segmentId: "t", today });
  assert.equal(r.calls.length, 2);
  assert.equal(r.uniqueCalls, 1);
  assert.equal(r.issues.duplicateRows, 1);
  assert.equal(r.calls[0].hasTranscriptError, true);
});

test("overrides from the dashboard win over the sheet's transcript error column", () => {
  const r = parseRows(sheet([[46331, "d1-vce-9", "A", "Pass", "Pass", "Yes"]]), {
    segmentId: "t", today, overrides: { "t_d1-vce-9_Pace/Rushing": false }
  });
  assert.equal(r.calls[0].params["Pace/Rushing"].error, false);
});
