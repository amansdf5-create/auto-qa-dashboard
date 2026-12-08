const fs = require("fs");
const os = require("os");
const path = require("path");
const test = require("node:test");
const assert = require("node:assert/strict");

const TMP_DIR = fs.mkdtempSync(path.join(os.tmpdir(), "qa-vr-"));
process.env.DATA_DIR = TMP_DIR;

const vr = require("../server/verticalReport");
const mailer = require("../server/mailer");
const { startFakeSmtp } = require("./helpers/fakeSmtp");

test.after(() => fs.rmSync(TMP_DIR, { recursive: true, force: true }));

function makeMockDataService() {
  const segA = {
    id: "o1-male",
    name: "O1 Male",
    parameters: ["P1", "P2", "P3", "P4", "P5", "P6"].map(name => ({ name })),
    calls: [
      // Target day: 2026-12-02
      // P1: TP=1, FF=3 -> Recall 25% | TF=1, FP=1 -> Spec 50%
      // P2: TP=2, FF=2 -> Recall 50% | TF=0, FP=2 -> Spec 0%
      // P3: TP=3, FF=1 -> Recall 75% | TF=3, FP=1 -> Spec 75%
      // P4: TP=0, FF=1 -> Recall 0%  | TF=4, FP=0 -> Spec 100% (no FP)
      // P5: TP=3, FF=1 -> Recall 75% (FF=1) | TF=1, FP=3 -> Spec 25%
      // P6: TP=4, FF=0 -> Recall 100% (excluded from Low Recall) | TF=2, FP=2 -> Spec 50% (FP=2)
      { date: "2026-12-02", params: { P1: { auto: "P", manual: "P", error: false }, P2: { auto: "P", manual: "P", error: false }, P3: { auto: "P", manual: "P", error: false }, P4: { auto: "F", manual: "P", error: false }, P5: { auto: "P", manual: "P", error: false }, P6: { auto: "P", manual: "P", error: false } } },
      { date: "2026-12-02", params: { P1: { auto: "F", manual: "P", error: false }, P2: { auto: "P", manual: "P", error: false }, P3: { auto: "P", manual: "P", error: false }, P4: { auto: "F", manual: "F", error: false }, P5: { auto: "P", manual: "P", error: false }, P6: { auto: "P", manual: "P", error: false } } },
      { date: "2026-12-02", params: { P1: { auto: "F", manual: "P", error: false }, P2: { auto: "F", manual: "P", error: false }, P3: { auto: "P", manual: "P", error: false }, P4: { auto: "F", manual: "F", error: false }, P5: { auto: "P", manual: "P", error: false }, P6: { auto: "P", manual: "P", error: false } } },
      { date: "2026-12-02", params: { P1: { auto: "F", manual: "P", error: false }, P2: { auto: "F", manual: "P", error: false }, P3: { auto: "F", manual: "P", error: false }, P4: { auto: "F", manual: "F", error: false }, P5: { auto: "F", manual: "P", error: false }, P6: { auto: "P", manual: "P", error: false } } },
      { date: "2026-12-02", params: { P1: { auto: "F", manual: "F", error: false }, P2: { auto: "P", manual: "F", error: false }, P3: { auto: "F", manual: "F", error: false }, P4: { auto: "F", manual: "F", error: false }, P5: { auto: "P", manual: "F", error: false }, P6: { auto: "F", manual: "F", error: false } } },
      { date: "2026-12-02", params: { P1: { auto: "P", manual: "F", error: false }, P2: { auto: "P", manual: "F", error: false }, P3: { auto: "F", manual: "F", error: false }, P4: { auto: "F", manual: "P", error: true },  P5: { auto: "P", manual: "F", error: false }, P6: { auto: "F", manual: "F", error: false } } },
      { date: "2026-12-02", params: { P3: { auto: "F", manual: "F", error: false }, P5: { auto: "P", manual: "F", error: false }, P6: { auto: "P", manual: "F", error: false } } },
      { date: "2026-12-02", params: { P3: { auto: "P", manual: "F", error: false }, P5: { auto: "F", manual: "F", error: false }, P6: { auto: "P", manual: "F", error: false } } },
      // Different day (must be ignored for 2026-12-02)
      { date: "2026-12-01", params: { P6: { auto: "F", manual: "P", error: false } } }
    ]
  };
  const segB = {
    id: "pc-male",
    name: "PC Male",
    parameters: [{ name: "Opening" }],
    calls: [
      { date: "2026-12-02", params: { Opening: { auto: "P", manual: "P", error: false } } },
      { date: "2026-12-02", params: { Opening: { auto: "F", manual: "F", error: false } } }
    ]
  };
  const map = new Map([[segA.id, segA], [segB.id, segB]]);
  return {
    segments: map,
    allSegmentDefs: () => [{ id: "o1-male", name: "O1 Male" }, { id: "pc-male", name: "PC Male" }],
    syncStaleSheets: async () => ({ success: true, skipped: true })
  };
}

test("computeVerticalReport computes exact daily Top 5 Low Recall and Top 5 Low Specificity", () => {
  const ds = makeMockDataService();
  const report = vr.computeVerticalReport(ds, { date: "2026-12-02", minSideAudits: 1, excludeTranscriptErrors: true });
  assert.equal(report.totalCalls, 10);
  assert.equal(report.segments.length, 2);
  assert.equal(report.segmentsWithFailures, 1);

  const o1 = report.segments[0];
  assert.equal(o1.dailyCalls, 8);
  // Top 5 Low Recall: P4 (0%), P1 (25%), P2 (50%), P3 (75%), P5 (75%) — P6 is 100% so excluded
  assert.deepEqual(o1.lowRecall.map(r => r.name), ["P4", "P1", "P2", "P3", "P5"]);
  assert.equal(o1.lowRecall[0].recall, 0);
  assert.equal(o1.lowRecall[1].recall, 25);

  // Top 5 Low Specificity: P2 (0%), P5 (25%), P6 (50%, FP=2), P1 (50%, FP=1), P3 (75%) — P4 is 100% so excluded
  assert.deepEqual(o1.lowSpecificity.map(r => r.name), ["P2", "P5", "P6", "P1", "P3"]);
  assert.equal(o1.lowSpecificity[0].specificity, 0);
  assert.equal(o1.lowSpecificity[2].fp, 2);

  // Clean segment (PC Male) has no failures
  const pc = report.segments[1];
  assert.equal(pc.lowRecall.length, 0);
  assert.equal(pc.lowSpecificity.length, 0);

  const email = vr.draftVerticalEmail(report, { senderName: "Ashutosh Bajpai" });
  assert.match(email.html, /Top 5 Low Recall/);
  assert.match(email.html, /Top 5 Low Specificity/);
  assert.match(email.html, /width="50%"/);
  assert.match(email.html, /O1 Male/);
  assert.match(email.html, /PC Male/);
  assert.match(email.text, /Thanks,\nAshutosh Bajpai/);
});

test("recipient validation splits To, CC, BCC and mailer sends BCC safely", async () => {
  assert.throws(() => vr.validateRecipients([{ name: "Bad", email: "not-an-email", type: "to" }]), /valid email/);
  assert.throws(() => vr.validateRecipients([{ name: "A", email: "a@x.com", type: "to" }, { name: "B", email: "A@x.com", type: "cc" }]), /twice/);

  const split = vr.splitRecipients([
    { name: "Direct User", email: "to@traya.health", type: "to" },
    { name: "CC User", email: "cc@traya.health", type: "cc" },
    { name: "BCC User", email: "bcc@traya.health", type: "bcc" }
  ]);
  assert.equal(split.to.length, 1);
  assert.equal(split.cc.length, 1);
  assert.equal(split.bcc.length, 1);

  // Gmail API raw MIME includes Bcc header; SMTP MIME omits Bcc header while delivering RCPT TO
  const gmailMime = mailer.buildMime({ from: "sender@traya.health", fromName: "Sender", ...split, subject: "Test", text: "hi", html: "<p>hi</p>" });
  assert.match(gmailMime, /^Bcc: "?(?:BCC User|<bcc@traya\.health>)/m);
  const smtpMime = mailer.buildMime({ from: "sender@traya.health", fromName: "Sender", ...split, omitBccHeader: true, subject: "Test", text: "hi", html: "<p>hi</p>" });
  assert.doesNotMatch(smtpMime, /^Bcc:/m);
});

test("runScheduledReport is idempotent per IST day and delivers To, CC, BCC via SMTP", async () => {
  const ds = makeMockDataService();
  vr.saveConfig({
    recipients: [
      { name: "Lead", email: "lead@traya.health", type: "to" },
      { name: "QA", email: "qa@traya.health", type: "cc" },
      { name: "Audit", email: "mgr@traya.health", type: "bcc" }
    ],
    schedule: { enabled: true, hourIst: 20, minuteIst: 0 },
    minSideAudits: 1
  });

  const smtp = await startFakeSmtp({ password: "app-pass" });
  Object.assign(process.env, {
    MAIL_FROM: "ashutoshbajpai@traya.health",
    MAIL_FROM_NAME: "Ashutosh Bajpai",
    MAIL_TRANSPORT: "smtp",
    SMTP_HOST: "127.0.0.1",
    SMTP_PORT: String(smtp.port),
    SMTP_USER: "ashutoshbajpai@traya.health",
    SMTP_PASS: "app-pass"
  });
  try {
    const first = await vr.runScheduledReport({ dataService: ds, syncBeforeSend: false });
    assert.equal(first.ok, true);
    assert.equal(first.mode, "scheduled");
    assert.equal(smtp.messages.length, 1);
    assert.deepEqual(smtp.messages[0].to.sort(), ["lead@traya.health", "mgr@traya.health", "qa@traya.health"]);
    assert.doesNotMatch(smtp.messages[0].data, /^Bcc:/m);

    // Second automated run on the same IST day is skipped
    const second = await vr.runScheduledReport({ dataService: ds, syncBeforeSend: false });
    assert.equal(second.skipped, true);
    assert.equal(second.reason, "already_sent_today");
    assert.equal(smtp.messages.length, 1);
  } finally {
    smtp.close();
    for (const k of ["MAIL_FROM", "MAIL_FROM_NAME", "MAIL_TRANSPORT", "SMTP_HOST", "SMTP_PORT", "SMTP_USER", "SMTP_PASS"]) delete process.env[k];
  }
});

test("scheduled report waits for a running sync, retries twice, then sends with a warning if a sheet still fails", async () => {
  const ds = makeMockDataService();
  let syncing = true, ready = false, syncCalls = 0;
  ds.isSyncing = () => syncing;
  ds.waitForSyncIdle = async () => { await new Promise(r => setTimeout(r, 50)); syncing = false; return true; };
  ds.syncStaleSheets = async () => { syncCalls++; if (syncing) return { success: false, reason: "sync_in_progress" }; return { success: true, skipped: true }; };
  ds.syncCompleteSinceBoot = () => (ready ? { ready: true, notReady: [], failed: [] } : { ready: false, notReady: ["CRM Audit Sheet (O1 to O4)"], failed: [{ sheet: "CRM Audit Sheet (O1 to O4)", fileName: "x.xlsx", error: "timed out after 90s" }] });
  vr.saveConfig({ recipients: [{ name: "Lead", email: "lead@traya.health", type: "to" }], schedule: { enabled: true, hourIst: 20, minuteIst: 0 } });

  const smtp = await startFakeSmtp({ password: "app-pass" });
  Object.assign(process.env, { MAIL_FROM: "a@traya.health", MAIL_TRANSPORT: "smtp", SMTP_HOST: "127.0.0.1", SMTP_PORT: String(smtp.port), SMTP_USER: "a@traya.health", SMTP_PASS: "app-pass" });
  try {
    // Remove any earlier scheduled send for today so this run is not skipped
    require("../server/store").writeJson("vertical_report_log.json", []);
    await assert.rejects(vr.runScheduledReport({ dataService: ds }), err => err.status === 503 && /O1 to O4/.test(err.message));
    assert.equal(smtp.messages.length, 0, "nothing is sent while a sheet is unsynced");
    assert.equal(syncing, false, "it waited for the running sync");
    assert.ok(syncCalls >= 1);

    // Second try still waits; the third sends anyway, with a warning naming the sheet,
    // so one broken sheet can never stop the daily email
    await assert.rejects(vr.runScheduledReport({ dataService: ds }), err => err.status === 503);
    assert.equal(smtp.messages.length, 0);
    const sent = await vr.runScheduledReport({ dataService: ds });
    assert.equal(sent.ok, true);
    assert.equal(smtp.messages.length, 1);
    // Bodies are base64: decode the plain-text part
    const parts = smtp.messages[0].data.split(/\r?\n\r?\n/);
    const body = parts.map(p => { try { return Buffer.from(p.replace(/\s+/g, ""), "base64").toString("utf-8"); } catch (e) { return ""; } }).join("\n");
    assert.match(body, /Data warning/);
    assert.match(body, /timed out after 90s/);
  } finally {
    smtp.close();
    for (const k of ["MAIL_FROM", "MAIL_TRANSPORT", "SMTP_HOST", "SMTP_PORT", "SMTP_USER", "SMTP_PASS"]) delete process.env[k];
  }
});
