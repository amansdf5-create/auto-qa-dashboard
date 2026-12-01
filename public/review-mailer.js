// Daily fail review emails (admins only). Lives inside the Parameter Summary tab.
// Uses esc(), api(), apiWrite() and showToast() from app.js. Values from the file are escaped.
(function () {
  const R = { dumpId: null, upload: null, preview: null, confirmArmed: false, recipients: [] };
  const $ = id => document.getElementById(id);
  const isAdmin = () => document.body.dataset.role === "admin";
  const fmt = n => Number(n || 0).toLocaleString("en-IN");

  function syncVisibility() {
    const admin = isAdmin();
    const viewerBox = $("review-viewer-only");
    const adminBox = $("review-admin-area");
    if (viewerBox) viewerBox.classList.toggle("hidden", admin);
    if (adminBox) adminBox.classList.toggle("hidden", !admin);
    if (!admin) return;

    const hasDatedDump = Boolean(R.dumpId && R.upload && R.upload.meta && R.upload.meta.dateRange);
    const empty = $("review-empty");
    const panel = $("review-panel");
    if (empty) empty.classList.toggle("hidden", hasDatedDump);
    if (panel) panel.classList.toggle("hidden", !hasDatedDump);

    if (empty && !hasDatedDump && R.dumpId) {
      $("review-empty-title").innerText = "Uploaded file has no date column";
      $("review-empty-desc").innerText = "Daily Fail Review needs an evaluated_at (or date) column so you can select a day. Upload a dated Auto QA export to continue.";
    } else if (empty && !hasDatedDump) {
      $("review-empty-title").innerText = "No Auto QA dump uploaded yet";
      $("review-empty-desc").innerHTML = 'Upload an Auto QA export CSV/Excel file (with an <span class="font-mono">evaluated_at</span> date column) here or in the Parameter Summary tab to pick a day and send review emails.';
    }
  }

  function onShow() {
    syncVisibility();
    if (isAdmin()) {
      loadStatus();
      loadRecipients();
    }
    if (window.lucide) window.lucide.createIcons();
  }

  async function onAnalysis(dumpId, upload) {
    R.upload = upload || null;
    if (!dumpId || !upload || !upload.facets || !upload.meta || !upload.meta.dateRange) {
      R.dumpId = dumpId || null;
      R.preview = null;
      R.confirmArmed = false;
      syncVisibility();
      return;
    }
    if (dumpId === R.dumpId) { syncVisibility(); return; }
    R.dumpId = dumpId;
    R.preview = null;
    R.confirmArmed = false;
    syncVisibility();

    const bar = $("review-file-bar");
    if (bar) {
      bar.innerHTML = `
        <div>Active dump: <strong class="text-slate-900">${esc(upload.file.name)}</strong> · ${fmt(upload.meta.calls)} calls · ${esc(upload.meta.dateRange.from)} to ${esc(upload.meta.dateRange.to)}</div>
        <button onclick="switchView('dumps')" class="text-indigo-700 hover:underline font-semibold">View in Parameter Summary →</button>`;
    }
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
    saved_temporary: "This host has no persistent disk, so the mapping is lost on restart. To keep it, copy the text under \"Paste a list instead\" into the QA_RECIPIENTS setting on Render.",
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
            <thead><tr class="text-[11px] text-slate-700">${["Parameter", "Call IDs", "Segment", "QA name"].map(h => `<th class="border border-slate-200 bg-slate-50 px-2 py-1">${h}</th>`).join("")}</tr></thead>
            <tbody>${m.groups.map(g => `<tr class="text-[11px] align-top"><td class="border border-slate-200 px-2 py-1 font-semibold">${esc(g.parameter)}</td><td class="border border-slate-200 px-2 py-1 font-mono">${g.callIds.map(esc).join("<br>")}</td><td class="border border-slate-200 px-2 py-1">${esc(g.segment)}</td><td class="border border-slate-200 px-2 py-1">${esc(g.qaName)} (${fmt(g.callIds.length)})</td></tr>`).join("")}</tbody>
          </table>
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
  // ---- QA mapping by segment ---------------------------------------------
  const DEFAULT_SEGMENTS = ["PC Male", "PC Female", "O1 Male", "O1 Female", "O2 Male", "O2 Female", "O3 Male", "O3 Female", "O4 Male", "O4 Female", "O5 Male", "O5 Female", "Presales Male"];
  const normSeg = s => String(s || "").toLowerCase().replace(/[^a-z0-9]/g, "");
  let MAP = []; // [{ segment, qas: [{ name, email }] }]

  function mapFromRecipients(list) {
    const segs = [...DEFAULT_SEGMENTS];
    if (R.preview) for (const s of R.preview.segments) segs.push(s.label);
    for (const q of list) for (const s of q.segments) segs.push(s);
    const out = [], seen = new Map();
    for (const s of segs) { const k = normSeg(s); if (k && !seen.has(k)) { seen.set(k, out.length); out.push({ segment: s, qas: [] }); } }
    for (const q of list) for (const s of q.segments) out[seen.get(normSeg(s))].qas.push({ name: q.name, email: q.email });
    return out;
  }

  function readInputs() {
    document.querySelectorAll("#qa-map-segments [data-seg]").forEach(card => {
      const m = MAP[Number(card.dataset.seg)];
      m.qas = [...card.querySelectorAll("[data-row]")].map(r => ({ name: r.querySelector("[data-f=name]").value.trim(), email: r.querySelector("[data-f=email]").value.trim() }));
    });
  }

  function renderMap() {
    const input = "px-2 py-1 border border-[#EAECF0] rounded-md text-xs w-full";
    $("qa-map-segments").innerHTML = MAP.map((m, i) => `
      <div data-seg="${i}" class="border border-[#EAECF0] rounded-xl p-3">
        <div class="flex items-center justify-between mb-2">
          <div class="text-xs font-bold text-slate-900">${esc(m.segment)} <span class="font-normal text-slate-500">(${m.qas.filter(q => q.email).length} QA${m.qas.filter(q => q.email).length === 1 ? "" : "s"})</span></div>
          <button onclick="ReviewMailer.addQa(${i})" class="px-2 py-0.5 rounded-md border border-slate-200 text-[11px] font-semibold hover:bg-slate-50">+ Add QA</button>
        </div>
        ${m.qas.length ? m.qas.map((q, j) => `
          <div data-row="${j}" class="grid grid-cols-[1fr_1.4fr_auto] gap-2 mb-1.5">
            <input data-f="name" type="text" maxlength="80" placeholder="QA name" value="${esc(q.name)}" class="${input}">
            <input data-f="email" type="email" maxlength="120" placeholder="name@traya.health" value="${esc(q.email)}" class="${input}">
            <button onclick="ReviewMailer.removeQa(${i},${j})" class="px-2 text-slate-400 hover:text-rose-600 text-sm" aria-label="Remove">×</button>
          </div>`).join("") : '<p class="text-[11px] text-slate-400">No QA yet. Emails for this segment will not be sent.</p>'}
      </div>`).join("");
  }

  function setMsg(text, tone) {
    const msg = $("qa-list-msg");
    msg.className = `text-[11px] min-h-[16px] ${tone === "error" ? "text-rose-600" : tone === "ok" ? "text-emerald-700" : "text-amber-700"}`;
    msg.innerText = text || "";
  }

  async function openQaList() {
    await loadRecipients();
    MAP = mapFromRecipients(R.recipients);
    renderMap();
    $("qa-list-text").value = R.recipients.map(q => `${q.name}, ${q.email}, ${q.segments.join("; ")}`).join("\n");
    setMsg(SOURCE_NOTE[R.source] || "", "warn");
    $("qa-list-modal").classList.remove("hidden");
  }
  function closeQaList() { $("qa-list-modal").classList.add("hidden"); }
  function addQa(i) { readInputs(); MAP[i].qas.push({ name: "", email: "" }); renderMap(); }
  function removeQa(i, j) { readInputs(); MAP[i].qas.splice(j, 1); renderMap(); }
  function addSegment() {
    readInputs();
    const v = $("qa-map-new-segment").value.trim();
    if (!v) return;
    if (!MAP.some(m => normSeg(m.segment) === normSeg(v))) MAP.push({ segment: v, qas: [{ name: "", email: "" }] });
    $("qa-map-new-segment").value = "";
    renderMap();
  }
  function applyPaste() {
    const list = [];
    const lines = $("qa-list-text").value.split(/\r?\n/).map(l => l.trim()).filter(Boolean);
    for (let i = 0; i < lines.length; i++) {
      const parts = lines[i].split(/[,\t]/).map(x => x.trim());
      if (parts.length < 3) return setMsg(`Pasted line ${i + 1}: write Name, email, segment(s)`, "error");
      list.push({ name: parts[0], email: parts[1], segments: parts.slice(2).join(";").split(";").map(x => x.trim()).filter(Boolean) });
    }
    MAP = mapFromRecipients(list);
    renderMap();
    setMsg("Pasted list applied below. Click Save mapping to keep it.", "warn");
  }

  async function saveQaList() {
    readInputs();
    const byEmail = new Map();
    for (const m of MAP) for (const q of m.qas) {
      if (!q.name && !q.email) continue;
      if (!q.name || !q.email) return setMsg(`${m.segment}: every QA needs both a name and an email.`, "error");
      const k = q.email.toLowerCase();
      if (!byEmail.has(k)) byEmail.set(k, { name: q.name, email: q.email, segments: [] });
      if (!byEmail.get(k).segments.includes(m.segment)) byEmail.get(k).segments.push(m.segment);
    }
    const res = await apiWrite("/api/review/recipients", { body: JSON.stringify({ recipients: [...byEmail.values()] }) });
    const body = await res.json().catch(() => ({}));
    if (!res.ok) return setMsg(body.error || "Could not save", "error");
    R.recipients = body.recipients;
    R.source = body.source;
    $("qa-list-text").value = R.recipients.map(q => `${q.name}, ${q.email}, ${q.segments.join("; ")}`).join("\n");
    const c = $("review-qa-count"); if (c) c.innerText = `(${R.recipients.length})`;
    setMsg(`Saved ${R.recipients.length} QA(s).` + (SOURCE_NOTE[R.source] ? " " + SOURCE_NOTE[R.source] : ""), R.source === "saved_temporary" ? "warn" : "ok");
    if (R.source !== "saved_temporary") setTimeout(closeQaList, 900);
  }

  window.ReviewMailer = { disconnectGmail, addQa, removeQa, addSegment, applyPaste, onAnalysis, onShow, preview, send, openQaList, closeQaList, saveQaList, _state: R };
})();
