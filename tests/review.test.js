const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("fs");
const os = require("os");
const path = require("path");
process.env.DATA_DIR = process.env.DATA_DIR || fs.mkdtempSync(path.join(os.tmpdir(), "qa-review-"));
const crypto = require("crypto");
const { parseCsv } = require("../server/dump/csv");
const { analyzeRows } = require("../server/dump/engine");
const review = require("../server/dump/review");
const mailer = require("../server/mailer");
const google = require("../server/googleAuth");
const { startFakeSmtp } = require("./helpers/fakeSmtp");

const today = new Date("2026-12-01T12:00:00Z");
const HEAD = "evaluation_id,call_id,agent_name,group_code,evaluated_at,qa_score,is_critical_fail,A,B,C,D";
const day = "Sun Nov 29 2026 10:00:00 GMT+0000 (Coordinated Universal Time)";
const cell = v => (v === "F" ? "0.00 / 0P / 1F / 0NA" : v === "P" ? "2.00 / 1P / 0F / 0NA" : v === "N" ? "null / 0P / 0F / 1NA" : "");
// 12 O3 calls: A fails 6 (50%), B fails 3 (25%), C fails 1 of 12, D only 4 evaluated (below the minimum)
function build() {
  const rows = [];
  for (let i = 0; i < 12; i++) {
    const v = { A: i < 6 ? "F" : "P", B: i < 3 ? "F" : "P", C: i === 11 ? "F" : "P", D: i < 4 ? "F" : "" };
    rows.push(`e${i},vce-${String(i).padStart(2, "0")},Agent,O3_MALE_PROBEG,${day},50,false,${cell(v.A)},${cell(v.B)},${cell(v.C)},${cell(v.D)}`);
  }
  rows.push(`e99,vce-pc1,Agent,PC_FEMALE_X,${day},50,false,${cell("F")},${cell("P")},${cell("P")},`);
  rows.push(`e98,vce-other-day,Agent,O3_MALE_PROBEG,Sat Nov 28 2026 10:00:00 GMT+0000 (Coordinated Universal Time),50,false,${cell("F")},${cell("F")},${cell("F")},`);
  return analyzeRows(parseCsv([HEAD, ...rows].join("\n")), { today });
}
const QAS = [
  { name: "Priya Shah", email: "priya@example.com", segments: ["O3 Male"] },
  { name: "Rohit Rao", email: "rohit@example.com", segments: ["O3_MALE_PROBEG"] }
];

test("segment names from group_code", () => {
  assert.equal(review.segmentLabel("O3_MALE_PROBEG"), "O3 Male");
  assert.equal(review.segmentLabel("O5_FEMALE_X"), "O5 Female");
  assert.equal(review.segmentLabel("PC_MALE"), "PC Male");
  assert.equal(review.segmentLabel("PRE_SALES_MALE"), "Presales Male");
  assert.equal(review.segmentLabel("SOMETHING"), "SOMETHING");
});

test("top parameters by Fail % for one day, with the minimum evaluated calls", () => {
  const a = build();
  const r = review.computeReview(a, { date: "2026-11-29", topN: 2, minEvaluated: 10, recipients: QAS });
  const o3 = r.segments.find(s => s.label === "O3 Male");
  assert.equal(o3.calls, 12); // the 28 Nov call is not included
  assert.deepEqual(o3.topParameters.map(t => [t.name, t.fail, t.evaluated, t.failPct]), [["A", 6, 12, 50], ["B", 3, 12, 25]]);
  assert.equal(o3.failedCalls, 6); // calls failing A or B (B fails are a subset of A here)
});

test("one email per segment to all its QAs, calls split evenly, one QA per call", () => {
  const a = build();
  const r = review.computeReview(a, { date: "2026-11-29", topN: 3, minEvaluated: 10, recipients: QAS });
  const o3 = r.emails.filter(e => e.segment === "O3 Male");
  assert.equal(o3.length, 1);
  assert.deepEqual(o3[0].to.map(t => t.email), ["priya@example.com", "rohit@example.com"]);
  const counts = o3[0].perQa.map(q => q.calls);
  assert.ok(Math.abs(counts[0] - counts[1]) <= 1);
  const ids = o3[0].rows.map(x => x.callId);
  assert.equal(new Set(ids).size, ids.length);
  // rows grouped by QA so each QA's calls sit together
  const names = o3[0].rows.map(x => x.qaName);
  assert.deepEqual(names, [...names].sort());
});

test("a segment with no QA mapped gives a warning, not an email", () => {
  const r = review.computeReview(build(), { date: "2026-11-29", topN: 5, minEvaluated: 1, recipients: QAS });
  assert.ok(r.warnings.some(w => w.startsWith("PC Female")));
  assert.ok(!r.emails.some(e => e.segment === "PC Female"));
});

test("email draft: team greeting, column order, no per-person line, escaping", () => {
  const m = review.draftEmail({ to: [{ name: "Priya Shah", email: "p@x.com" }, { name: "Rohit Rao", email: "r@x.com" }], segment: "O3 Male", date: "2026-11-29", topParameters: [{ name: "A <b>", failPct: 50 }], perQa: [{ name: "Priya Shah", calls: 1 }], rows: [{ callId: "<script>x</script>", segment: "O3 Male", failedParameters: ["A <b>"], qaName: "Priya Shah" }] }, { senderName: "Ashutosh Bajpai" });
  assert.equal(m.subject, "Auto QA fails to review: O3 Male, 29 November 2026 (1 call)");
  assert.match(m.html, /<th[^>]*>Parameter<\/th><th[^>]*>Call IDs<\/th><th[^>]*>Segment<\/th><th[^>]*>QA name<\/th>/);
  assert.ok(!m.html.includes("<script>"));
  assert.match(m.html, /&lt;script&gt;/);
  assert.match(m.text, /^Hi team,/);
  assert.ok(!/assigned to you/i.test(m.text + m.html));
  assert.ok(!/Priya,/.test(m.text));
  assert.match(m.text, /Calls per QA: Priya Shah: 1\./);
  assert.match(m.text, /Thanks,\nAshutosh Bajpai$/);
});

test("QA list validation", () => {
  assert.throws(() => review.validateRecipients([{ name: "A", email: "bad", segments: ["O3 Male"] }], mailer.EMAIL_RE), /not a valid email/);
  assert.throws(() => review.validateRecipients([{ name: "A", email: "a@x.com", segments: [] }], mailer.EMAIL_RE), /at least one segment/);
  assert.throws(() => review.validateRecipients([{ name: "A", email: "a@x.com", segments: ["X"] }, { name: "B", email: "A@x.com", segments: ["X"] }], mailer.EMAIL_RE), /listed twice/);
  assert.deepEqual(review.validateRecipients([{ name: " A ", email: " A@X.com ", segments: "O3 Male; PC Male" }], mailer.EMAIL_RE), [{ name: "A", email: "a@x.com", segments: ["O3 Male", "PC Male"] }]);
});

test("MIME message: headers, UTF-8 subject, both parts, no header injection", () => {
  const mime = mailer.buildMime({ from: "sender@traya.health", fromName: "Traya Auto QA", to: [{ name: "Priya\r\nBcc: evil@x.com", email: "priya@example.com" }], subject: "Review – O3 Male\r\nBcc: evil@x.com", text: "hello", html: "<p>hello</p>" });
  const head = mime.split("\r\n\r\n")[0];
  assert.ok(!/^Bcc:/m.test(head));
  assert.match(head, /^Subject: =\?UTF-8\?B\?/m);
  assert.match(mime, /Content-Type: text\/plain; charset=UTF-8/);
  assert.match(mime, /Content-Type: text\/html; charset=UTF-8/);
  assert.throws(() => mailer.buildMime({ from: "s@t.health", to: [{ name: "x", email: "not an email" }], subject: "s", text: "t", html: "h" }), /Invalid email/);
});

test("SMTP client sends through a server (login, recipients, dot-stuffing)", async () => {
  const smtp = await startFakeSmtp({ password: "app-pass" });
  try {
    const mime = mailer.buildMime({ from: "sender@traya.health", to: [{ name: "P", email: "priya@example.com" }], subject: "S", text: ".starts with a dot", html: "<p>x</p>" });
    const r = await mailer._internals.smtpSession({ host: "127.0.0.1", port: smtp.port, implicitTls: false, user: "sender@traya.health", pass: "app-pass", from: "sender@traya.health", recipients: ["priya@example.com"], mime });
    assert.equal(r.id, "FAKE123456");
    assert.equal(smtp.messages.length, 1);
    assert.deepEqual(smtp.messages[0].to, ["priya@example.com"]);
    assert.equal(smtp.messages[0].user, "sender@traya.health");
    await assert.rejects(mailer._internals.smtpSession({ host: "127.0.0.1", port: smtp.port, implicitTls: false, user: "u", pass: "wrong", from: "sender@traya.health", recipients: ["priya@example.com"], mime }), /SMTP/);
  } finally { smtp.close(); }
});

test("Gmail API sign-in acts as the sender mailbox (domain-wide delegation)", () => {
  const { privateKey } = crypto.generateKeyPairSync("rsa", { modulusLength: 2048 });
  const jwt = google._internals.signJwt({ email: "bot@proj.iam.gserviceaccount.com", key: privateKey.export({ type: "pkcs8", format: "pem" }) }, 1700000000, "https://www.googleapis.com/auth/gmail.send", "sender@traya.health");
  const claims = JSON.parse(Buffer.from(jwt.split(".")[1], "base64url"));
  assert.equal(claims.sub, "sender@traya.health");
  assert.equal(claims.scope, "https://www.googleapis.com/auth/gmail.send");
});

test("QA list from the QA_RECIPIENTS setting when nothing is saved", () => {
  const prev = process.env.QA_RECIPIENTS;
  process.env.QA_RECIPIENTS = "Priya Shah, priya@example.com, O3 Male; O4 Male | Rohit Rao, rohit@example.com, PC Male";
  try {
    const list = review.getRecipients();
    assert.deepEqual(list.map(q => [q.email, q.segments]), [["priya@example.com", ["O3 Male", "O4 Male"]], ["rohit@example.com", ["PC Male"]]]);
    assert.equal(review.recipientsSource(), "env");
    process.env.QA_RECIPIENTS = "bad line without email";
    assert.deepEqual(review.getRecipients(), []);
  } finally { if (prev === undefined) delete process.env.QA_RECIPIENTS; else process.env.QA_RECIPIENTS = prev; }
});

test("table rows: one parameter and one QA per row, call IDs grouped", () => {
  const e = { segment: "O3 Male", topParameters: [{ name: "A", failPct: 50 }, { name: "B", failPct: 25 }], perQa: [{ name: "Priya", calls: 2 }, { name: "Rohit", calls: 1 }],
    rows: [{ callId: "c1", failedParameters: ["A", "B"], qaName: "Priya" }, { callId: "c2", failedParameters: ["A"], qaName: "Priya" }, { callId: "c3", failedParameters: ["B"], qaName: "Rohit" }] };
  assert.deepEqual(review.groupRows(e).map(g => [g.parameter, g.callIds, g.segment, g.qaName]), [
    ["A", ["c1", "c2"], "O3 Male", "Priya"],
    ["B", ["c1"], "O3 Male", "Priya"],
    ["B", ["c3"], "O3 Male", "Rohit"]
  ]);
  const text = review.draftEmail({ ...e, to: [{ name: "Priya", email: "p@x.com" }], date: "2026-11-29" }).text;
  assert.match(text, /^A \| c1, c2 \| O3 Male \| Priya$/m);
});

test("segment filter and partial QA mapping allow sending a single mapped segment", () => {
  const a = build();
  const segs = review.availableSegments(a);
  assert.equal(segs.length, 2);
  assert.deepEqual(segs.map(s => [s.code, s.label]), [["O3_MALE_PROBEG", "O3 Male"], ["PC_FEMALE_X", "PC Female"]]);

  // Filter strictly to PC Female while only PC Female is mapped
  const onlyPc = review.computeReview(a, { date: "2026-11-29", topN: 5, minEvaluated: 1, segment: "PC_FEMALE_X", recipients: [{ name: "Neha", email: "neha@example.com", segments: ["PC Female"] }] });
  assert.equal(onlyPc.segments.length, 1);
  assert.equal(onlyPc.segments[0].label, "PC Female");
  assert.equal(onlyPc.emails.length, 1);
  assert.equal(onlyPc.emails[0].segment, "PC Female");

  // With All segments selected and only 1 QA mapped, mapped segment still prepares an email
  const partial = review.computeReview(a, { date: "2026-11-29", topN: 5, minEvaluated: 1, recipients: QAS });
  assert.equal(partial.segments.length, 2);
  assert.equal(partial.emails.length, 1);
  assert.equal(partial.emails[0].segment, "O3 Male");
  assert.ok(partial.warnings.some(w => w.startsWith("PC Female")));
});

test("email format template supports custom text, placeholders, per-call agent table, and reset", () => {
  const tpl = review.saveEmailTemplate({
    subject: "[AUDIT] {{segment}} - {{calls}} {{calls_word}}",
    greeting: "Hello QAs,",
    intro: "Review {{calls}} fails in {{segment}} for {{date}}.",
    ask: "Finish by {{due_by}}.",
    note: "Focus on closing script.",
    showTopParameters: false,
    showQaSplit: false,
    tableMode: "per_call",
    colParameter: "Param",
    colCallIds: "Call",
    colSegment: "Team",
    colAgent: "Advisor",
    colQaName: "Reviewer",
    closing: "Regards,\nQA Lead"
  });
  assert.equal(tpl.default.tableMode, "per_call");
  assert.equal(review.templateSource(), process.env.DATA_DIR ? "saved" : "saved_temporary");

  const draft = review.draftEmail({
    to: [{ name: "Priya", email: "p@x.com" }],
    segment: "O3 Male",
    segmentCode: "O3_MALE_PROBEG",
    date: "2026-11-29",
    topParameters: [{ name: "Tone", failPct: 50 }],
    perQa: [{ name: "Priya", calls: 1 }],
    rows: [{ callId: "c1", agent: "Rahul", failedParameters: ["Tone"], qaName: "Priya" }]
  }, { dueBy: "5 PM" });
  assert.equal(draft.subject, "[AUDIT] O3 Male - 1 call");
  assert.match(draft.text, /^Hello QAs,/);
  assert.match(draft.text, /Focus on closing script\./);
  assert.doesNotMatch(draft.text, /Top parameters by Fail %/);
  assert.match(draft.text, /Param \| Call \| Team \| Advisor \| Reviewer/);
  assert.match(draft.text, /Tone \| c1 \| O3 Male \| Rahul \| Priya/);
  assert.match(draft.text, /Regards,\nQA Lead$/);

  const reset = review.saveEmailTemplate({ reset: true });
  assert.equal(reset.default.subject, review.DEFAULT_EMAIL_TEMPLATE.subject);
  assert.equal(reset.default.tableMode, "grouped");
});

test("email format template supports per-segment overrides and All-segments apply", () => {
  review.saveEmailTemplate({ scope: "all", template: { subject: "Global {{segment}}", greeting: "Hi all," } });
  review.saveEmailTemplate({ scope: "O3_MALE_PROBEG", template: { subject: "O3 Special {{segment}}", greeting: "Hi O3 team," } });

  assert.equal(review.getEmailTemplate("O3_MALE_PROBEG").subject, "O3 Special {{segment}}");
  assert.equal(review.getEmailTemplate("O3 Male").greeting, "Hi O3 team,");
  assert.equal(review.getEmailTemplate("PC_MALE").subject, "Global {{segment}}");

  // Resetting just one segment restores the All-segments format without affecting All-segments
  review.saveEmailTemplate({ scope: "O3 Male", reset: true });
  assert.equal(review.getEmailTemplate("O3_MALE_PROBEG").subject, "Global {{segment}}");

  // Saving "All segments" replaces segment-specific overrides across every segment
  review.saveEmailTemplate({ scope: "PC_MALE", template: { subject: "PC Only" } });
  assert.equal(review.getEmailTemplate("PC_MALE").subject, "PC Only");
  const updatedAll = review.saveEmailTemplate({ scope: "all", template: { subject: "Updated All {{segment}}" } });
  assert.deepEqual(updatedAll.bySegment, {});
  assert.equal(review.getEmailTemplate("PC_MALE").subject, "Updated All {{segment}}");
  assert.equal(review.getEmailTemplate("O3_MALE_PROBEG").subject, "Updated All {{segment}}");

  review.saveEmailTemplate({ scope: "all", reset: true });
});
