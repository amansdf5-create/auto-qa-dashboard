// Tiny SMTP server for tests: records every message, plain TCP (no TLS), AUTH LOGIN accepted.
const net = require("net");

function startFakeSmtp({ password = "app-password" } = {}) {
  const messages = [];
  const server = net.createServer(sock => {
    let state = "cmd", data = "", from = null, to = [], authStep = 0, user = null, buf = "";
    const say = l => sock.write(l + "\r\n");
    say("220 fake.smtp ready");
    sock.on("data", chunk => {
      buf += chunk.toString("utf-8");
      let i;
      while ((i = buf.indexOf("\r\n")) !== -1) {
        const line = buf.slice(0, i);
        buf = buf.slice(i + 2);
        if (state === "data") {
          if (line === ".") { messages.push({ from, to, user, data: data.replace(/^\.\./gm, ".") }); data = ""; to = []; state = "cmd"; say("250 2.0.0 OK queued as FAKE123456"); }
          else data += line + "\r\n";
          continue;
        }
        if (authStep === 1) { user = Buffer.from(line, "base64").toString(); authStep = 2; say("334 UGFzc3dvcmQ6"); continue; }
        if (authStep === 2) { authStep = 0; Buffer.from(line, "base64").toString() === password ? say("235 2.7.0 Accepted") : say("535 5.7.8 Bad credentials"); continue; }
        const up = line.toUpperCase();
        if (up.startsWith("EHLO")) { sock.write("250-fake.smtp\r\n250-AUTH LOGIN\r\n250 SIZE 10000000\r\n"); }
        else if (up === "AUTH LOGIN") { authStep = 1; say("334 VXNlcm5hbWU6"); }
        else if (up.startsWith("MAIL FROM:")) { from = line.slice(10).replace(/[<>]/g, ""); say("250 OK"); }
        else if (up.startsWith("RCPT TO:")) { to.push(line.slice(8).replace(/[<>]/g, "")); say("250 OK"); }
        else if (up === "DATA") { state = "data"; say("354 Go ahead"); }
        else if (up === "QUIT") { say("221 Bye"); sock.end(); }
        else say("502 Not implemented");
      }
    });
    sock.on("error", () => {});
  });
  return new Promise(res => server.listen(0, "127.0.0.1", () => res({ port: server.address().port, messages, close: () => server.close() })));
}

module.exports = { startFakeSmtp };
