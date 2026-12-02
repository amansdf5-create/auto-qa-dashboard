// Outgoing email, no extra packages.
//
// Transports (MAIL_TRANSPORT, or picked automatically in this order):
//   gmail_oauth : Gmail API with a Google sign-in (OAuth web client) by MAIL_FROM, done once from the
//               dashboard ("Connect Gmail"). Uses HTTPS. See server/gmailOAuth.js.
//   gmail_api : Gmail API with the Google service account acting as MAIL_FROM (domain-wide
//               delegation, scope gmail.send). Uses HTTPS, so it works on Render's free plan.
//   smtp      : SMTP with SMTP_USER / SMTP_PASS (for Gmail: an app password), SMTP_HOST,
//               SMTP_PORT (465 implicit TLS or 587 STARTTLS).
//   none      : nothing configured; emails can be previewed but not sent.
// Credentials live only in server environment variables; they are never sent to a browser.
const tls = require("tls");
const net = require("net");
const crypto = require("crypto");
const googleAuth = require("./googleAuth");
const gmailOAuth = require("./gmailOAuth");

const GMAIL_SEND_SCOPE = "https://www.googleapis.com/auth/gmail.send";
const EMAIL_RE = /^[^\s@<>(),;:"\[\]]+@[^\s@<>(),;:"\[\]]+\.[^\s@<>(),;:"\[\]]+$/;

function config() {
  const oauth = gmailOAuth.status();
  const from = (process.env.MAIL_FROM || oauth.email || "").trim();
  const smtp = { host: process.env.SMTP_HOST || "smtp.gmail.com", port: Number(process.env.SMTP_PORT || 465), user: process.env.SMTP_USER || from, pass: process.env.SMTP_PASS || "" };
  let transport = (process.env.MAIL_TRANSPORT || "").trim().toLowerCase();
  if (!transport) transport = oauth.configured ? "gmail_oauth" : googleAuth.serviceAccountEmail() && from ? "gmail_api" : smtp.pass && from ? "smtp" : "none";
  return { from, fromName: (process.env.MAIL_FROM_NAME || "Traya Auto QA").trim(), transport, smtp, oauth };
}

function status() {
  const c = config();
  if (c.transport === "gmail_oauth") {
    return { transport: c.transport, from: c.from || null, ready: Boolean(c.from && c.oauth.connected), oauth: c.oauth };
  }
  const ready = c.transport === "gmail_api" ? Boolean(c.from && googleAuth.serviceAccountEmail()) : c.transport === "smtp" ? Boolean(c.from && c.smtp.pass) : false;
  return { transport: c.transport, from: c.from || null, ready };
}

// ---------------------------------------------------------------------------
// MIME message (multipart/alternative: plain text + HTML, UTF-8)
// ---------------------------------------------------------------------------
const noCrLf = s => String(s || "").replace(/[\r\n]+/g, " ").trim();
function encodeHeader(s) {
  const v = noCrLf(s);
  return /^[\x20-\x7e]*$/.test(v) ? v : `=?UTF-8?B?${Buffer.from(v, "utf-8").toString("base64")}?=`;
}
function address(name, email) {
  if (!EMAIL_RE.test(email)) throw new Error(`Invalid email address: ${email}`);
  return name ? `${encodeHeader(name.replace(/"/g, ""))} <${email}>` : `<${email}>`;
}
const wrap76 = b64 => b64.replace(/.{1,76}/g, "$&\r\n");

function buildMime({ from, fromName, to = [], cc = [], bcc = [], omitBccHeader = false, subject, text, html }) {
  const boundary = `b_${crypto.randomBytes(12).toString("hex")}`;
  const toList = to.map(r => address(r.name, r.email));
  const ccList = cc.map(r => address(r.name, r.email));
  const bccList = omitBccHeader ? [] : bcc.map(r => address(r.name, r.email));
  const effectiveTo = toList.length ? toList.join(", ") : address(fromName, from);
  const headers = [
    `From: ${address(fromName, from)}`,
    `To: ${effectiveTo}`,
    ccList.length ? `Cc: ${ccList.join(", ")}` : null,
    bccList.length ? `Bcc: ${bccList.join(", ")}` : null,
    `Subject: ${encodeHeader(subject)}`,
    `Date: ${new Date().toUTCString().replace("GMT", "+0000")}`,
    `Message-ID: <${crypto.randomBytes(16).toString("hex")}@${from.split("@")[1]}>`,
    "MIME-Version: 1.0",
    `Content-Type: multipart/alternative; boundary="${boundary}"`
  ].filter(Boolean);
  return [
    ...headers, "",
    `--${boundary}`, "Content-Type: text/plain; charset=UTF-8", "Content-Transfer-Encoding: base64", "", wrap76(Buffer.from(text, "utf-8").toString("base64")),
    `--${boundary}`, "Content-Type: text/html; charset=UTF-8", "Content-Transfer-Encoding: base64", "", wrap76(Buffer.from(html, "utf-8").toString("base64")),
    `--${boundary}--`, ""
  ].join("\r\n");
}

// ---------------------------------------------------------------------------
// Gmail API
// ---------------------------------------------------------------------------
async function sendGmailApi(c, mime, viaOAuth = false) {
  const token = viaOAuth ? await gmailOAuth.getAccessToken() : await googleAuth.getAccessToken({ scope: GMAIL_SEND_SCOPE, subject: c.from });
  if (!token) throw new Error("No Google service account configured (GOOGLE_SERVICE_ACCOUNT_JSON)");
  const res = await fetch("https://gmail.googleapis.com/gmail/v1/users/me/messages/send", {
    method: "POST",
    headers: { Authorization: `Bearer ${token}`, "Content-Type": "application/json" },
    body: JSON.stringify({ raw: Buffer.from(mime, "utf-8").toString("base64url") }),
    signal: AbortSignal.timeout(30000)
  });
  if (!res.ok) {
    let detail = "";
    try { detail = (await res.json()).error.message; } catch (e) { /* no body */ }
    throw new Error(`Gmail API refused the message (HTTP ${res.status}${detail ? `: ${detail}` : ""})`);
  }
  const body = await res.json();
  return { id: body.id };
}

// ---------------------------------------------------------------------------
// Minimal SMTP client (AUTH LOGIN, implicit TLS on 465 or STARTTLS on 587)
// ---------------------------------------------------------------------------
function smtpSession(opts) {
  return new Promise((resolve, reject) => {
    const timeoutMs = opts.timeoutMs || 30000;
    let socket;
    let buffer = "";
    let waiter = null;
    const fail = err => { try { socket && socket.destroy(); } catch (e) { /* closed */ } reject(err); };

    const onData = chunk => {
      buffer += chunk.toString("utf-8");
      // a complete reply ends with a line "NNN text" (space after the code)
      const lines = buffer.split("\r\n");
      for (let i = 0; i < lines.length - 1; i++) {
        if (/^\d{3} /.test(lines[i])) {
          const reply = lines.slice(0, i + 1).join("\n");
          buffer = lines.slice(i + 1).join("\r\n");
          const w = waiter; waiter = null;
          if (w) w(reply);
          return;
        }
      }
    };
    const read = () => new Promise(res => { waiter = res; });
    const attach = s => {
      s.setTimeout(timeoutMs, () => fail(new Error("SMTP server timed out")));
      s.on("data", onData);
      s.on("error", fail);
    };
    const cmd = async (line, expect) => {
      if (line !== null) socket.write(line + "\r\n");
      const reply = await read();
      const code = Number(reply.slice(0, 3));
      if (!expect.includes(code)) throw new Error(`SMTP ${line ? line.split(" ")[0] : "greeting"} failed: ${reply.split("\n").pop().replace(/AUTH.*/i, "AUTH")}`);
      return reply;
    };

    const run = async () => {
      await cmd(null, [220]);
      let ehlo = await cmd(`EHLO ${opts.helo || "auto-qa-dashboard"}`, [250]);
      if (!opts.implicitTls && /STARTTLS/i.test(ehlo) && !opts.noTls) {
        await cmd("STARTTLS", [220]);
        socket.removeAllListeners("data");
        socket = tls.connect({ socket, servername: opts.host });
        attach(socket);
        await new Promise((res, rej) => { socket.once("secureConnect", res); socket.once("error", rej); });
        ehlo = await cmd(`EHLO ${opts.helo || "auto-qa-dashboard"}`, [250]);
      }
      await cmd("AUTH LOGIN", [334]);
      await cmd(Buffer.from(opts.user).toString("base64"), [334]);
      await cmd(Buffer.from(opts.pass).toString("base64"), [235]);
      await cmd(`MAIL FROM:<${opts.from}>`, [250]);
      for (const r of opts.recipients) await cmd(`RCPT TO:<${r}>`, [250, 251]);
      await cmd("DATA", [354]);
      // dot-stuffing: a line starting with "." gets an extra "."
      const data = opts.mime.replace(/\r?\n/g, "\r\n").replace(/^\./gm, "..");
      socket.write(data.endsWith("\r\n") ? data : data + "\r\n");
      const done = await cmd(".", [250]);
      try { socket.write("QUIT\r\n"); } catch (e) { /* closing */ }
      socket.end();
      resolve({ id: (done.match(/[\w.-]{8,}/g) || []).pop() || null });
    };

    const connectOpts = { host: opts.host, port: opts.port };
    socket = opts.implicitTls ? tls.connect({ ...connectOpts, servername: opts.host }) : net.connect(connectOpts);
    attach(socket);
    socket.once(opts.implicitTls ? "secureConnect" : "connect", () => run().catch(fail));
  });
}

async function sendSmtp(c, mime, recipients) {
  return smtpSession({ host: c.smtp.host, port: c.smtp.port, implicitTls: c.smtp.port === 465, user: c.smtp.user, pass: c.smtp.pass, from: c.from, recipients, mime });
}

// ---------------------------------------------------------------------------
async function send({ to = [], cc = [], bcc = [], subject, text, html }) {
  const c = config();
  if (!c.from) throw new Error("Gmail is not connected or MAIL_FROM is not set on the server");
  const allRecipients = [...to, ...cc, ...bcc];
  if (!allRecipients.length) throw new Error("Add at least one recipient (To, CC, or BCC)");
  if (c.transport === "smtp") {
    const mime = buildMime({ from: c.from, fromName: c.fromName, to, cc, bcc, omitBccHeader: true, subject, text, html });
    return { transport: "smtp", ...(await sendSmtp(c, mime, allRecipients.map(r => r.email))) };
  }
  const mime = buildMime({ from: c.from, fromName: c.fromName, to, cc, bcc, subject, text, html });
  if (c.transport === "gmail_oauth") return { transport: "gmail_oauth", ...(await sendGmailApi(c, mime, true)) };
  if (c.transport === "gmail_api") return { transport: "gmail_api", ...(await sendGmailApi(c, mime)) };
  throw new Error("Email sending is not set up on the server (see README: Daily fail review emails)");
}

module.exports = { send, status, buildMime, EMAIL_RE, _internals: { smtpSession, encodeHeader, config } };
