// Daily fail review emails (admins only). Lives inside the Parameter Summary tab.
// Uses esc(), api(), apiWrite() and showToast() from app.js. Values from the file are escaped.
(function () {
  const R = { dumpId: null, preview: null, confirmArmed: false, recipients: [] };
  const $ = id => document.getElementById(id);
  const isAdmin = () => document.body.dataset.role === "admin";
  const fmt = n => Number(n || 0).toLocaleString("en-IN");

  async function onAnalysis(dumpId, upload) {
    const panel = $("review-panel");
    if (!panel) return;
    const show = Boolean(dumpId) && isAdmin() && upload && upload.facets && upload.meta.dateRange;
    panel.classList.toggle("hidden", !show);
    if (!show || dumpId === R.dumpId) return;
    R.dumpId = dumpId;
    R.preview = null;
    R.confirmArmed = false;
    $("review-output").innerHTML = `<p class="text-[11px] text-slate-500">Pick a day and click Preview emails.</p>`;
    const res = await api(`/api/dump/${encodeURIComponent(dumpId)}/review/days`);
    if (!res.ok) return;
    const { days } = await res.json();
    $("review-day").innerHTML = days.map(d => `<option value="${esc(d.date)}">${esc(d.date)} (${fmt(d.calls)} calls)</option>`).join("");
    loadStatus();
    loadRecipients();
  }

  async function loadStatus() {
    const res = await api("/api/review/mail-status");
    if (!res.ok) return;
    const st = await res.json();
    const via = { gmail_oauth: "Gmail (signed in)", gmail_api: "Gmail API", smtp: "Gmail SMTP" }[st.transport] || st.transport;
    const btn = "ml-2 px-2 py-0.5 rounded-md border border-slate-300 bg-white hover:bg-slate-50 text-[11px] font-semibold";
    if (st.transport === "gmail_oauth") {
      $("review-mail-status").innerHTML = st.ready
        ? `Sends from <strong>${esc(st.from)}</strong> via ${via} <a href="/api/review/oauth/start" class="${btn}">Reconnect</a><button onclick="ReviewMailer.disconnectGmail(this)" class="${btn}">Disconnect</button>`
        : `<span class="text-amber-700">Gmail is not connected yet. Sign in once as <strong>${esc(st.from || "the sender")}</strong>.</span> <a href="/api/review/oauth/start" class="${btn}">Connect Gmail</a>
           <div class="text-[10px] text-slate-500 mt-1">Redirect URI to allow in Google Cloud for this client: <code>${esc(st.redirectUri)}</code></div>`;
      return;
    }
    $("review-mail-status").innerHTML = st.ready
      ? `Sends from <strong>${esc(st.from)}</strong> via ${via}`
      : `<span class="text-amber-700">Sending is not set up on the server yet: you can preview, not send.</span>`;
  }

  // two clicks to disconnect (no browser dialogs)
  async function disconnectGmail(b) {
    if (b && b.dataset.armed !== "1") { b.dataset.armed = "1"; b.innerText = "Click again to disconnect"; setTimeout(() => { if (b.isConnected) { b.dataset.armed = ""; b.innerText = "Disconnect"; } }, 6000); return; }
    await apiWrite("/api/review/oauth/disconnect", { body: "{}" });
    loadStatus();
  }

  async function loadRecipients() {
    const res = await api("/api/review/recipients");
    if (!res.ok) return;
    const body = await res.json();
    R.recipients = body.recipients || [];
    R.source = body.source;
    $("review-qa-count").innerText = `(${R.recipients.length})`;
  }
  const SOURCE_NOTE = {
    env: "Loaded from the QA_RECIPIENTS setting on the server. Saving here overrides it until the server restarts.",
    saved_temporary: "Saved on the server, but this host has no persistent disk: the list is lost on restart. Put it in the QA_RECIPIENTS setting on Render to keep it.",
    saved: "", none: ""
  };

  // ---------------------------------------------------------------------------
  async function preview() {
    if (!R.dumpId) return;
    const out = $("review-output");
    out.innerHTML = `<p class="text-[11px] text-slate-500">Preparing emails...</p>`;
    R.confirmArmed = false;
    const t0 = performance.now();
    const res = await apiWrite(`/api/dump/${encodeURIComponent(R.dumpId)}/review/preview`, {
      body: JSON.stringify({ date: $("review-day").value, topN: Number($("review-topn").value), minEvaluated: Number($("review-min").value), dueBy: $("review-due").value })
    });
    const body = await res.json().catch(() => ({}));
    if (!res.ok) { out.innerHTML = `<p class="text-[11px] text-rose-600">${esc(body.error || `Preview failed (HTTP ${res.status})`)}</p>`; return; }
    R.preview = body;
    R.preview.clientMs = performance.now() - t0;
    window.__reviewTimings = { previewMs: R.preview.clientMs };
    renderPreview();
  }

  function renderPreview() {
    const p = R.preview, out = $("review-output");
    const notes = [...p.warnings];
    for (const a of p.alreadySent) notes.push(`${a.segment}: emails for ${p.date} were already sent ${a.sends} time(s). Sending again needs a second confirmation.`);
    if (!p.mail.ready) notes.push("Sending is not set up on the server yet. Ask tech to set MAIL_FROM and the Google service account (or an SMTP app password); see README.");

    const segHtml = p.segments.map(s => `
      <div class="border border-[#EAECF0] rounded-xl p-3">
        <div class="flex flex-wrap items-center justify-between gap-2">
          <div class="text-xs font-bold text-slate-900">${esc(s.label)} <span class="font-normal text-slate-500">(${esc(s.code || "no group_code")})</span></div>
          <div class="text-[11px] text-slate-600">${fmt(s.calls)} calls that day, <strong>${fmt(s.failedCalls)}</strong> to review, ${s.qas.length} QA(s)</div>
        </div>
        <div class="mt-2 flex flex-wrap gap-1.5">${s.topParameters.map(t => `<span class="px-2 py-0.5 rounded-md bg-rose-50 border border-rose-100 text-[11px] text-rose-800">${esc(t.name)}: ${t.failPct}% (${fmt(t.fail)} of ${fmt(t.evaluated)})</span>`).join("") || '<span class="text-[11px] text-slate-500">No parameter qualified</span>'}</div>
        ${s.qas.length ? `<div class="mt-2 text-[11px] text-slate-600">Split: ${s.qas.map(q => `${esc(q.name)} ${fmt(q.calls)}`).join(", ")}</div>` : ""}
      </div>`).join("");

    const mailHtml = p.emails.map((m, i) => `
      <details class="border border-[#EAECF0] rounded-xl" ${i === 0 ? "open" : ""}>
        <summary class="px-3 py-2 cursor-pointer text-xs flex flex-wrap gap-x-3 gap-y-0.5 items-center">
          <span class="font-bold text-slate-900">${esc(m.segment)}</span><span class="text-slate-500">to ${esc(m.to.map(t => t.name + " <" + t.email + ">").join(", "))}</span>
          <span class="text-slate-700">${esc(m.subject)}</span>
        </summary>
        <div class="px-3 pb-3 overflow-x-auto">
          <table class="text-left border-collapse mt-1">
            <thead><tr class="text-[11px] text-slate-700">${["Parameter", "Call ID", "Segment", "QA name"].map(h => `<th class="border border-slate-200 bg-slate-50 px-2 py-1">${h}</th>`).join("")}</tr></thead>
            <tbody>${m.rows.slice(0, 50).map(r => `<tr class="text-[11px]"><td class="border border-slate-200 px-2 py-1">${esc(r.failedParameters.join(", "))}</td><td class="border border-slate-200 px-2 py-1 font-mono">${esc(r.callId)}</td><td class="border border-slate-200 px-2 py-1">${esc(r.segment)}</td><td class="border border-slate-200 px-2 py-1">${esc(r.qaName)}</td></tr>`).join("")}</tbody>
          </table>
          ${m.rows.length > 50 ? `<p class="text-[10px] text-slate-500 mt-1">Showing 50 of ${fmt(m.rows.length)} rows here; the email has all of them.</p>` : ""}
        </div>
      </details>`).join("");

    const total = p.emails.reduce((s, m) => s + m.calls, 0);
    out.innerHTML = `
      ${notes.length ? `<ul class="list-disc pl-5 text-[11px] text-amber-800 space-y-0.5">${notes.map(n => `<li>${esc(n)}</li>`).join("")}</ul>` : ""}
      <div class="grid gap-2">${segHtml}</div>
      <div class="flex flex-wrap items-center justify-between gap-2 pt-1">
        <div class="text-xs text-slate-700"><strong>${p.emails.length}</strong> email(s) to QAs, <strong>${fmt(total)}</strong> calls in total <span class="text-slate-400">(prepared in ${Math.round(p.clientMs)} ms)</span></div>
        <button id="review-send-btn" onclick="ReviewMailer.send()" ${p.emails.length && p.mail.ready ? "" : "disabled"} class="px-4 py-2 rounded-xl bg-emerald-600 hover:bg-emerald-700 text-white text-xs font-bold shadow-xs flex items-center gap-1.5 disabled:opacity-50">
          <i data-lucide="send" class="w-3.5 h-3.5"></i><span>Send email</span>
        </button>
      </div>
      <div id="review-send-result"></div>
      <div class="space-y-2">${mailHtml}</div>`;
    if (window.lucide) window.lucide.createIcons();
  }

  // Two clicks: the first arms the button, the second sends
  async function send(force = false) {
    const p = R.preview;
    if (!p) return;
    const btn = $("review-send-btn");
    if (!R.confirmArmed && !force) {
      R.confirmArmed = true;
      btn.querySelector("span").innerText = `Confirm: send ${p.emails.length} email(s)`;
      btn.classList.replace("bg-emerald-600", "bg-rose-600");
      setTimeout(() => {
        if (R.confirmArmed && btn.isConnected) { R.confirmArmed = false; btn.querySelector("span").innerText = "Send email"; btn.classList.replace("bg-rose-600", "bg-emerald-600"); }
      }, 8000);
      return;
    }
    R.confirmArmed = false;
    btn.disabled = true;
    btn.querySelector("span").innerText = "Sending...";
    const result = $("review-send-result");
    const res = await apiWrite("/api/review/send", { body: JSON.stringify({ previewId: p.previewId, force }) });
    const body = await res.json().catch(() => ({}));
    if (res.status === 409) {
      result.innerHTML = `<div class="p-3 rounded-xl bg-amber-50 border border-amber-200 text-[11px] text-amber-900">${esc(body.error)} <button onclick="ReviewMailer.send(true)" class="ml-2 underline font-semibold">Send again anyway</button></div>`;
      btn.disabled = false; btn.querySelector("span").innerText = "Send email";
      return;
    }
    if (!res.ok && !body.results) {
      result.innerHTML = `<p class="text-[11px] text-rose-600">${esc(body.error || `Send failed (HTTP ${res.status})`)}</p>`;
      btn.disabled = false; btn.querySelector("span").innerText = "Send email";
      return;
    }
    R.preview = null; // a preview can be sent once
    result.innerHTML = `
      <div class="p-3 rounded-xl ${body.failed ? "bg-amber-50 border-amber-200" : "bg-emerald-50 border-emerald-200"} border text-[11px]">
        <div class="font-bold mb-1">${fmt(body.sent)} sent, ${fmt(body.failed)} failed</div>
        ${body.results.map(r => `<div>${r.status === "sent" ? "✓" : "✕"} ${esc(r.to)} (${esc(r.segment)}, ${fmt(r.calls)} calls)${r.error ? `: <span class="text-rose-700">${esc(r.error)}</span>` : ""}</div>`).join("")}
      </div>`;
    btn.querySelector("span").innerText = "Sent";
    if (window.showToast) showToast(`${body.sent} review email(s) sent`);
  }

  // ---------------------------------------------------------------------------
  // QA list editor
  // ---------------------------------------------------------------------------
  async function openQaList() {
    await loadRecipients();
    $("qa-list-text").value = R.recipients.map(q => `${q.name}, ${q.email}, ${q.segments.join("; ")}`).join("\n");
    $("qa-list-msg").className = "text-[11px] min-h-[16px] mt-1 text-amber-700";
    $("qa-list-msg").innerText = SOURCE_NOTE[R.source] || "";
    $("qa-list-modal").classList.remove("hidden");
  }
  function closeQaList() { $("qa-list-modal").classList.add("hidden"); }

  async function saveQaList() {
    const msg = $("qa-list-msg");
    const lines = $("qa-list-text").value.split(/\r?\n/).map(l => l.trim()).filter(Boolean);
    const recipients = [];
    for (let i = 0; i < lines.length; i++) {
      const parts = lines[i].split(/[,\t]/).map(s => s.trim());
      if (parts.length < 3) { msg.className = "text-[11px] min-h-[16px] mt-1 text-rose-600"; msg.innerText = `Line ${i + 1}: write Name, email, segment(s)`; return; }
      recipients.push({ name: parts[0], email: parts[1], segments: parts.slice(2).join(";").split(";").map(s => s.trim()).filter(Boolean) });
    }
    const res = await apiWrite("/api/review/recipients", { body: JSON.stringify({ recipients }) });
    const body = await res.json().catch(() => ({}));
    if (!res.ok) { msg.className = "text-[11px] min-h-[16px] mt-1 text-rose-600"; msg.innerText = body.error || "Could not save"; return; }
    R.recipients = body.recipients;
    R.source = body.source;
    $("review-qa-count").innerText = `(${R.recipients.length})`;
    msg.className = "text-[11px] min-h-[16px] mt-1 text-emerald-700";
    msg.innerText = `Saved ${R.recipients.length} QA(s).`;
    setTimeout(closeQaList, 700);
  }

  window.ReviewMailer = { disconnectGmail, onAnalysis, preview, send, openQaList, closeQaList, saveQaList, _state: R };
})();
