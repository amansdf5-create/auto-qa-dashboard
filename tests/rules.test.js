const test = require("node:test");
const assert = require("node:assert/strict");
const { normalizeVerdict, normalizeDate, weekOfMonth, outcome, gte, lt } = require("../server/rules");

test("verdicts follow spec section 3.1", () => {
  const cases = {
    P: ["pass", "PASS", "Paas", "Psss", "P-ASS", "p", "pace", "Pass ", "paaa", "passssss"],
    F: ["fail", "FAIL", "Fai", "Faill", "fsil", "Fall", "f", "Fail'", "fial"],
    N: ["na", "NA", "NA (VARIABLE ERROR)", "naa", "n/a", "n a", "ma", "n", "Na"],
    "": ["", null, undefined, "-", "-=", "Incomplete call", "Language Isssue ", "Call drop", "1", "0", "true", "c", "nc", "past", "passed on retry", "pending"]
  };
  for (const [expected, values] of Object.entries(cases)) {
    for (const v of values) assert.equal(normalizeVerdict(v), expected, `${JSON.stringify(v)} should be ${expected || "blank"}`);
  }
});

test("dates: formats auditors actually type", () => {
  const today = new Date("2026-12-01T06:00:00Z");
  const d = v => (normalizeDate(v, { today }) || {}).iso || null;
  assert.equal(d(46356), "2026-11-30");                 // Excel serial
  assert.equal(d("46356"), "2026-11-30");
  assert.equal(d("27th aug"), "2026-08-27");
  assert.equal(d("3RD SEPT"), "2026-09-03");
  assert.equal(d("12 sept."), "2026-09-12");
  assert.equal(d("13th sep."), "2026-09-13");
  assert.equal(d("5 oct."), "2026-10-05");
  assert.equal(d("27th agust"), "2026-08-27");
  assert.equal(d("13/ 10/26"), "2026-10-13");
  assert.equal(d("28/09/ 2026"), "2026-09-28");
  assert.equal(d("21-11-2026"), "2026-11-21");
  assert.equal(d("v21/11/2026"), "2026-11-21");
  assert.equal(d("2026-11-05"), "2026-11-05");
  assert.equal(d(new Date(2026, 10, 5)), "2026-11-05");
});

test("dates: impossible, typo or future dates are rejected, never guessed", () => {
  const today = new Date("2026-12-01T06:00:00Z");
  const d = v => normalizeDate(v, { today });
  for (const v of ["Faketesting", "206-09-18", "31/02/2026", "11/23/2026", "2023-11-23", "16/12/2026", "27th xyz", "", null]) {
    assert.equal(d(v), null, JSON.stringify(v));
  }
});

test("dates without a year never land in the future", () => {
  const jan = new Date("2027-01-05T06:00:00Z");
  assert.equal(normalizeDate("27th dec", { today: jan }).iso, "2026-12-27");
  assert.equal(normalizeDate("3rd jan", { today: jan }).iso, "2027-01-03");
});

test("week partitioning (section 3.4)", () => {
  assert.equal(weekOfMonth(1), "Week 1");
  assert.equal(weekOfMonth(7), "Week 1");
  assert.equal(weekOfMonth(8), "Week 2");
  assert.equal(weekOfMonth(14), "Week 2");
  assert.equal(weekOfMonth(15), "Week 3");
  assert.equal(weekOfMonth(21), "Week 3");
  assert.equal(weekOfMonth(22), "Week 4");
  assert.equal(weekOfMonth(31), "Week 4");
});

test("confusion cells with Pass as the positive class", () => {
  assert.equal(outcome("P", "P"), "true_pass");
  assert.equal(outcome("F", "F"), "true_fail");
  assert.equal(outcome("F", "P"), "false_fail");
  assert.equal(outcome("P", "F"), "false_pass");
  assert.equal(outcome("N", "F"), "na_mismatch");
  assert.equal(outcome("N", "N"), "na_agree");
  assert.equal(outcome("", ""), "blank");
});

test("threshold comparisons are not broken by floating point", () => {
  assert.equal(0.95 - 0.9 >= 0.05, false); // the raw comparison is wrong
  assert.equal(gte(0.95 - 0.9, 0.05), true);
  assert.equal(lt(0.88, 0.9 - 0.02), false);
  assert.equal(lt(0.8799, 0.88), true);
});
