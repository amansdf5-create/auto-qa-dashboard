// Daily fail review emails (admins only). Dedicated sidebar tab (#view-review) below Parameter Summary.
// Uses esc(), api(), apiWrite() and showToast() from app.js. All file-derived text is escaped.
(function () {
  const LS_QA_KEY = "traya_review_qa_recipients_v1";
  const LS_TPL_KEY = "traya_review_email_template_v1";

  const R = {
    dumpId: null,
    upload: null,
    preview: null,
    previewSeg: "",          // "" = All, "__ready__" = Ready only, or segmentCode
    confirmAll: false,
    activeDraftCode: null,
    draftEditMode: false,
    recipients: [],
    template: null,
    templateBundle: null,
    templateScope: "all",
    templateVariables: [],
    templateDefaults: null,
    templateSource: "default",
    persistent: false,
    persistenceMode: "temporary",
    lastTplField: null,
    segmentsMeta: [],
    log: []
  };
  const $ = id => document.getElementById(id);
  const isAdmin = () => document.body.dataset.role === "admin";
  const fmt = n => Number(n || 0).toLocaleString("en-IN");
  const normSeg = s => String(s || "").toLowerCase().replace(/[^a-z0-9]/g, "");
  const codeKey = m => String(m.segmentCode || m.segment || "");

  function readLS(key) {
    try { const raw = localStorage.getItem(key); return raw ? JSON.parse(raw) : null; } catch { return null; }
  }
  function writeLS(key, val) {
    try { if (val === null) localStorage.removeItem(key); else localStorage.setItem(key, JSON.stringify(val)); } catch { /* quota */ }
  }

  function segOptionLabel(s) {
    if (!s) return "";
    const same = normSeg(s.label) === normSeg(s.code);
    const name = same ? s.label : `${s.label} (${s.code})`;
    return `${name} — ${fmt(s.calls)} calls`;
  }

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
      loadTemplate();
    }
    if (window.lucide) window.lucide.createIcons();
  }

  async function onAnalysis(dumpId, upload) {
    R.upload = upload || null;
    if (!dumpId || !upload || !upload.facets || !upload.meta || !upload.meta.dateRange) {
      R.dumpId = dumpId || null;
      R.preview = null;
      R.confirmAll = false;
      R.segmentsMeta = [];
      syncVisibility();
      return;
    }
    if (dumpId === R.dumpId) { syncVisibility(); return; }
    R.dumpId = dumpId;
    R.preview = null;
    R.previewSeg = "";
    R.confirmAll = false;
    syncVisibility();

    const bar = $("review-file-bar");
    if (bar) {
      bar.innerHTML = `
        <div class="min-w-0 break-words">Active dump: <strong class="text-slate-900">${esc(upload.file.name)}</strong> · ${fmt(upload.meta.calls)} calls · ${esc(upload.meta.dateRange.from)} to ${esc(upload.meta.dateRange.to)}</div>
        <button onclick="switchView('dumps')" class="text-indigo-700 hover:underline font-semibold shrink-0 whitespace-nowrap">View in Parameter Summary →</button>`;
    }
    $("review-output").innerHTML = `<p class="text-[11px] text-slate-500">Pick a day (and optional segment filter) and click Preview emails.</p>`;
    const res = await api(`/api/dump/${encodeURIComponent(dumpId)}/review/days`);
    if (!res.ok) return;
    const { days = [], segments = [] } = await res.json();
    R.segmentsMeta = segments;
    $("review-day").innerHTML = days.map(d => `<option value="${esc(d.date)}">${esc(d.date)} (${fmt(d.calls)} calls)</option>`).join("");
    const segEl = $("review-segment");
    if (segEl) {
      segEl.innerHTML = `<option value="">All segments (${segments.length})</option>` +
        segments.map(s => `<option value="${esc(s.code)}">${esc(segOptionLabel(s))}</option>`).join("");
    }
    loadStatus();
    loadRecipients();
    loadTemplate();
  }

  async function loadStatus() {
    const res = await api("/api/review/mail-status");
    if (!res.ok) return;
    const st = await res.json();
    const prevReady = R.preview && R.preview.mail ? R.preview.mail.ready : null;
    if (R.preview) R.preview.mail = st;
    const via = { gmail_oauth: "Gmail (signed in)", gmail_api: "Gmail API", smtp: "Gmail SMTP" }[st.transport] || st.transport;
    const btn = "ml-2 px-2 py-0.5 rounded-md border border-slate-300 bg-white hover:bg-slate-50 text-[11px] font-semibold inline-block";
    if (st.transport === "gmail_oauth") {
      const persistHint = st.ready && !st.persistent
        ? `<div class="text-[10px] text-amber-700 mt-1">Temporary disk: connection will reset when Render restarts unless <code>STATE_GIST_ID</code> + <code>GITHUB_STATE_TOKEN</code> (or <code>UPSTASH_REDIS_REST_URL</code> / <code>GMAIL_TOKEN_ENC</code> / <code>DATA_DIR</code>) is set on Render.</div>`
        : st.ready && st.persistent
          ? `<div class="text-[10px] text-emerald-700 mt-0.5">Saved permanently — stays connected across restarts and all devices.</div>`
          : "";
      $("review-mail-status").innerHTML = st.ready
        ? `Sends from <strong>${esc(st.from)}</strong> via ${via} <a href="/api/review/oauth/start" class="${btn}">Reconnect</a><button onclick="ReviewMailer.disconnectGmail(this)" class="${btn}">Disconnect</button>${persistHint}`
        : `<span class="text-amber-700 font-semibold">Gmail OAuth client ready — click Connect Gmail to sign in${st.from ? ` as <strong>${esc(st.from)}</strong>` : ""}.</span> <a href="/api/review/oauth/start" class="${btn} border-indigo-300 text-indigo-700 bg-indigo-50 hover:bg-indigo-100">Connect Gmail</a>
           <div class="text-[10px] text-slate-500 mt-1 break-all">Redirect URI required in Google Cloud Console: <code>${esc(st.redirectUri)}</code></div>`;
    } else {
      $("review-mail-status").innerHTML = st.ready
        ? `Sends from <strong>${esc(st.from)}</strong> via ${via}`
        : `<span class="text-amber-700">Sending is not set up on the server yet: you can inspect drafts and preview emails, not send. Set <code>GOOGLE_OAUTH_CLIENT_ID</code> &amp; <code>GOOGLE_OAUTH_CLIENT_SECRET</code> (or SMTP / service account) on Render.</span>`;
    }
    if (R.preview && prevReady !== st.ready) renderPreview();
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
    let body = await res.json();
    R.persistent = Boolean(body.persistent);
    R.persistenceMode = body.persistenceMode || (R.persistent ? "disk" : "temporary");
    // Auto-restore QA mapping from browser backup ONLY on ephemeral hosts without remote/disk persistence
    if (!body.persistent && body.source === "none" && (!body.recipients || !body.recipients.length)) {
      const backup = readLS(LS_QA_KEY);
      if (Array.isArray(backup) && backup.length) {
        const restoreRes = await apiWrite("/api/review/recipients", { body: JSON.stringify({ recipients: backup }) });
        if (restoreRes.ok) {
          body = await restoreRes.json();
          if (window.showToast) showToast(`Restored ${body.recipients.length} QA mapping(s) from browser backup`);
        }
      }
    }
    R.recipients = body.recipients || [];
    R.source = body.source;
    if (!body.persistent && R.recipients.length) writeLS(LS_QA_KEY, R.recipients);
    const badge = $("review-qa-count");
    if (badge) badge.innerText = `(${R.recipients.length})`;
  }

  async function loadTemplate() {
    const res = await api("/api/review/template");
    if (!res.ok) return;
    let body = await res.json();
    R.persistent = Boolean(body.persistent);
    R.persistenceMode = body.persistenceMode || (R.persistent ? "disk" : "temporary");
    if (!body.persistent && body.source === "default") {
      const backup = readLS(LS_TPL_KEY);
      if (backup && typeof backup === "object") {
        const restoreRes = await apiWrite("/api/review/template", { body: JSON.stringify(backup.default ? { scope: "all", template: backup.default } : { scope: "all", template: backup }) });
        if (restoreRes.ok) body = await restoreRes.json();
      }
    }
    R.templateBundle = body.bundle || { default: body.template, bySegment: {} };
    R.template = R.templateBundle.default || body.template;
    R.templateVariables = body.variables || [];
    R.templateDefaults = body.defaults;
    R.templateSource = body.source;
  }

  const SOURCE_NOTE = {
    env: "Loaded from QA_RECIPIENTS on Render. Saving updates server storage.",
    saved_temporary: "Saved on server (ephemeral disk) & backed up in this browser. For permanent cross-device sharing, set STATE_GIST_ID + GITHUB_STATE_TOKEN (or UPSTASH_REDIS_REST_URL / QA_RECIPIENTS) on Render.",
    saved: "Saved permanently — shared across all devices and restarts.", none: ""
  };

  // ---------------------------------------------------------------------------
  // Preview Page & Segment Filtering
  // ---------------------------------------------------------------------------
  async function preview() {
    if (!R.dumpId) return;
    const out = $("review-output");
    out.innerHTML = `<p class="text-[11px] text-slate-500">Preparing emails...</p>`;
    R.confirmAll = false;
    const seg = $("review-segment") ? $("review-segment").value : "";
    const t0 = performance.now();
    const res = await apiWrite(`/api/dump/${encodeURIComponent(R.dumpId)}/review/preview`, {
      body: JSON.stringify({
        date: $("review-day").value,
        segment: seg,
        topN: Number($("review-topn").value),
        minEvaluated: Number($("review-min").value),
        dueBy: $("review-due").value
      })
    });
    const body = await res.json().catch(() => ({}));
    if (!res.ok) { out.innerHTML = `<p class="text-[11px] text-rose-600">${esc(body.error || `Preview failed (HTTP ${res.status})`)}</p>`; return; }
    R.preview = body;
    R.previewSeg = "";
    R.preview.clientMs = performance.now() - t0;
    window.__reviewTimings = { previewMs: R.preview.clientMs };
    renderPreview();
  }

  function setPreviewFilter(val) {
    R.previewSeg = val || "";
    R.confirmAll = false;
    renderPreview();
  }

  function matchesFilter(segCode, segLabel, hasEmail) {
    const f = R.previewSeg;
    if (!f) return true;
    if (f === "__ready__") return hasEmail;
    return String(segCode || segLabel) === f;
  }

  function filteredEmails() {
    const p = R.preview;
    if (!p) return [];
    if (!R.previewSeg || R.previewSeg === "__ready__") return p.emails;
    return p.emails.filter(m => codeKey(m) === R.previewSeg);
  }

  function formatEmailTable(m) {
    const df = m.draftFields || {};
    const headers = df.headers || ["Parameter", "Call IDs", "Segment", "QA name"];
    const rows = df.rows || m.groups || [];
    const isPerCall = df.tableMode === "per_call";
    return `
      <div class="overflow-x-auto">
        <table class="w-full text-left border-collapse text-[11px]">
          <thead>
            <tr class="text-slate-700">
              ${headers.map(h => `<th class="border border-slate-200 bg-slate-50 px-2.5 py-1.5 font-semibold">${esc(h)}</th>`).join("")}
            </tr>
          </thead>
          <tbody>
            ${rows.map(g => `
              <tr class="align-top bg-white">
                <td class="border border-slate-200 px-2.5 py-1.5 font-semibold text-slate-900">${esc(g.parameter)}</td>
                <td class="border border-slate-200 px-2.5 py-1.5 font-mono text-[11px] text-slate-800">${(g.callIds || []).map(esc).join("<br>")}</td>
                <td class="border border-slate-200 px-2.5 py-1.5 whitespace-nowrap">${esc(g.segment)}</td>
                ${isPerCall ? `<td class="border border-slate-200 px-2.5 py-1.5 whitespace-nowrap">${esc(g.agent || "-")}</td>` : ""}
                <td class="border border-slate-200 px-2.5 py-1.5 whitespace-nowrap">${esc(g.qaName)}${!isPerCall && g.callIds ? ` (${fmt(g.callIds.length)})` : ""}</td>
              </tr>`).join("")}
          </tbody>
        </table>
      </div>`;
  }

  const nlHtml = s => esc(s).replace(/\r?\n/g, "<br>");

  function renderDraftDocument(m, fromAddr) {
    const df = m.draftFields;
    if (df) {
      return `
        <div class="bg-white border border-slate-200 rounded-xl p-4 space-y-2.5 text-xs text-slate-800 leading-relaxed">
          ${fromAddr ? `<div class="text-[11px] text-slate-500 border-b border-slate-100 pb-2"><strong>From:</strong> ${esc(fromAddr)}<br><strong>To:</strong> ${esc(m.to.map(t => `${t.name} <${t.email}>`).join(", "))}<br><strong>Subject:</strong> ${esc(m.subject)}</div>` : `<div class="text-[11px] text-slate-500 border-b border-slate-100 pb-2"><strong>Subject:</strong> ${esc(m.subject)}</div>`}
          ${df.greeting ? `<p>${nlHtml(df.greeting)}</p>` : ""}
          ${df.intro ? `<p>${nlHtml(df.intro)}</p>` : ""}
          ${df.ask ? `<p>${nlHtml(df.ask)}</p>` : ""}
          ${df.note ? `<p class="bg-slate-50 border-l-2 border-indigo-400 px-3 py-2 text-slate-700">${nlHtml(df.note)}</p>` : ""}
          ${df.showTopParameters && df.topParametersLine ? `<p><strong>${esc(df.topParametersLine)}</strong></p>` : ""}
          ${df.showQaSplit && df.qaSplitLine ? `<p><strong>${esc(df.qaSplitLine)}</strong></p>` : ""}
          ${formatEmailTable(m)}
          ${df.closing ? `<p class="pt-1">${nlHtml(df.closing)}</p>` : ""}
        </div>`;
    }
    return formatEmailTable(m);
  }

  function uniqueCallIds(m) {
    const ids = new Set();
    const rows = (m.draftFields && m.draftFields.rows) || m.groups || [];
    for (const g of rows) for (const id of (g.callIds || [])) ids.add(id);
    return [...ids];
  }

  function renderPreview() {
    const p = R.preview, out = $("review-output");
    if (!p) return;

    const mailByCode = new Map(p.emails.map(m => [codeKey(m), m]));
    const readyCount = p.emails.length;
    const unsentAll = p.emails.filter(m => !m.sent);
    const unmappedCount = p.segments.filter(s => s.failedCalls > 0 && !s.qas.length).length;

    const visSegments = p.segments.filter(s => matchesFilter(s.code, s.label, mailByCode.has(String(s.code || s.label))));
    const visEmails = filteredEmails();
    const visUnsent = visEmails.filter(m => !m.sent);
    const totalVisCalls = visEmails.reduce((s, m) => s + m.calls, 0);

    const statusBanner = readyCount > 0
      ? `<div class="p-3 rounded-xl bg-emerald-50 border border-emerald-200 text-[11px] text-emerald-900 flex flex-wrap items-center justify-between gap-2">
           <div><strong>${readyCount} segment email${readyCount === 1 ? "" : "s"} ready to send</strong> (${fmt(p.emails.reduce((s, m) => s + m.calls, 0))} calls)${unmappedCount ? ` · <span class="text-emerald-800">${unmappedCount} unmapped segment(s) skipped automatically (not required)</span>` : ""}.</div>
           <div class="flex items-center gap-2">
             <button onclick="ReviewMailer.openTemplateEditor()" class="underline font-semibold text-emerald-900 hover:text-emerald-700">Edit email format</button>
             ${!p.mail.ready ? `<span class="text-amber-800 font-semibold">${p.mail.transport === "gmail_oauth" ? `Connect Gmail above to send` : `Configure server mail settings to send`}</span>` : ""}
           </div>
         </div>`
      : `<div class="p-3 rounded-xl bg-amber-50 border border-amber-200 text-[11px] text-amber-900 flex flex-wrap items-center justify-between gap-2">
           <div>No mapped segment has failed calls ready to email yet. Add at least 1 QA for any single segment — remaining unmapped segments will be skipped.</div>
           <button onclick="ReviewMailer.openQaList()" class="px-2.5 py-1 rounded-lg bg-white border border-amber-300 text-amber-900 font-semibold hover:bg-amber-100 shrink-0">Open QA Mapping</button>
         </div>`;

    const notesList = [...(p.warnings || [])];
    for (const a of (p.alreadySent || [])) notesList.push(`${a.segment}: emails for ${p.date} were already sent ${a.sends} time(s). Sending again requires confirmation.`);
    const notesBlock = notesList.length
      ? `<details class="border border-amber-200 bg-amber-50/50 rounded-xl px-3 py-2 text-[11px] text-amber-900">
           <summary class="cursor-pointer font-semibold">${notesList.length} segment note(s) / skipped segments — click to expand</summary>
           <ul class="list-disc pl-5 mt-1.5 space-y-0.5">${notesList.map(n => `<li>${esc(n)}</li>`).join("")}</ul>
         </details>`
      : "";

    const filterOpts = [
      `<option value="">All segments (${p.segments.length})</option>`,
      ...(readyCount > 0 && unmappedCount > 0 ? [`<option value="__ready__" ${R.previewSeg === "__ready__" ? "selected" : ""}>Ready to send only (${readyCount})</option>`] : []),
      ...p.segments.map(s => {
        const key = String(s.code || s.label);
        const tag = s.qas.length ? `${s.qas.length} QA` : "No QA";
        return `<option value="${esc(key)}" ${R.previewSeg === key ? "selected" : ""}>${esc(s.label)} (${fmt(s.failedCalls)} fails · ${tag})</option>`;
      })
    ].join("");

    const bulkLabel = visUnsent.length === 0 && visEmails.length > 0
      ? "All filtered sent ✓"
      : R.previewSeg && R.previewSeg !== "__ready__" && visUnsent.length === 1
        ? `Send ${visUnsent[0].segment} email`
        : `Send ${visUnsent.length === unsentAll.length ? "all ready" : "filtered"} (${visUnsent.length})`;

    const actionBar = `
      <div class="flex flex-wrap items-center justify-between gap-3 pt-1 pb-2 border-b border-[#EAECF0]">
        <div class="flex flex-wrap items-center gap-2.5 min-w-0">
          <div class="flex items-center gap-1.5">
            <label for="review-preview-filter" class="text-[11px] font-bold text-slate-600 whitespace-nowrap">Preview segment filter:</label>
            <select id="review-preview-filter" onchange="ReviewMailer.setPreviewFilter(this.value)" class="px-2.5 py-1.5 border border-[#EAECF0] rounded-lg text-xs max-w-[260px]">${filterOpts}</select>
          </div>
          <span class="text-xs text-slate-600"><strong>${visEmails.length}</strong> email(s), <strong>${fmt(totalVisCalls)}</strong> calls <span class="text-slate-400">(${Math.round(p.clientMs)} ms)</span></span>
        </div>
        <button id="review-send-btn" onclick="ReviewMailer.send()" ${visUnsent.length && p.mail.ready ? "" : "disabled"} class="px-4 py-2 rounded-xl bg-emerald-600 hover:bg-emerald-700 text-white text-xs font-bold shadow-xs flex items-center gap-1.5 disabled:opacity-50 shrink-0">
          <i data-lucide="send" class="w-3.5 h-3.5"></i><span>${esc(bulkLabel)}</span>
        </button>
      </div>`;

    const segHtml = visSegments.map(s => {
      const m = mailByCode.get(String(s.code || s.label));
      const badge = m && m.sent
        ? `<span class="px-2 py-0.5 rounded-md bg-emerald-100 text-emerald-800 text-[10px] font-bold">Sent ✓</span>`
        : m
          ? `<span class="px-2 py-0.5 rounded-md bg-indigo-50 text-indigo-700 text-[10px] font-bold">${m.custom ? "Edited · Ready" : "Ready"}</span>`
          : `<span class="px-2 py-0.5 rounded-md bg-slate-100 text-slate-600 text-[10px] font-semibold">Skipped (no QA)</span>`;
      const actions = m
        ? `<div class="flex flex-wrap items-center gap-1.5">
             <button onclick="ReviewMailer.openDraft('${esc(codeKey(m))}')" class="px-2.5 py-1 rounded-lg border border-slate-200 bg-white hover:bg-slate-50 text-slate-700 text-[11px] font-semibold">Preview Draft &amp; Call IDs</button>
             <button onclick="ReviewMailer.sendOne('${esc(codeKey(m))}', this)" ${p.mail.ready ? "" : "disabled"} class="px-2.5 py-1 rounded-lg ${m.sent ? "bg-slate-100 text-slate-600 border border-slate-200" : "bg-emerald-600 hover:bg-emerald-700 text-white"} text-[11px] font-bold disabled:opacity-50">${m.sent ? "Resend" : "Send email"}</button>
           </div>`
        : `<button onclick="ReviewMailer.openQaList('${esc(s.label)}')" class="px-2.5 py-1 rounded-lg border border-slate-200 bg-white hover:bg-slate-50 text-slate-700 text-[11px] font-semibold">+ Map QA</button>`;
      return `
        <div class="border border-[#EAECF0] rounded-xl p-3 space-y-2 min-w-0">
          <div class="flex flex-wrap items-center justify-between gap-2">
            <div class="flex flex-wrap items-center gap-2 min-w-0">
              <div class="text-xs font-bold text-slate-900">${esc(s.label)} <span class="font-normal text-slate-500">(${esc(s.code || "no group_code")})</span></div>
              ${badge}
            </div>
            <div class="flex flex-wrap items-center gap-2.5">
              <div class="text-[11px] text-slate-600">${fmt(s.calls)} calls, <strong>${fmt(s.failedCalls)}</strong> to review, ${s.qas.length} QA(s)</div>
              ${actions}
            </div>
          </div>
          <div class="flex flex-wrap gap-1.5">${s.topParameters.map(t => `<span class="px-2 py-0.5 rounded-md bg-rose-50 border border-rose-100 text-[11px] text-rose-800">${esc(t.name)}: ${t.failPct}% (${fmt(t.fail)} of ${fmt(t.evaluated)})</span>`).join("") || '<span class="text-[11px] text-slate-500">No parameter qualified</span>'}</div>
          ${s.qas.length ? `<div class="text-[11px] text-slate-600">Split: ${s.qas.map(q => `${esc(q.name)} ${fmt(q.calls)}`).join(", ")}</div>` : ""}
        </div>`;
    }).join("");

    const mailHtml = visEmails.map((m, i) => `
      <details class="border border-[#EAECF0] rounded-xl min-w-0 overflow-hidden" ${i === 0 || visEmails.length === 1 ? "open" : ""}>
        <summary class="px-3.5 py-2.5 cursor-pointer bg-slate-50/70 flex flex-wrap items-center justify-between gap-2 text-xs">
          <div class="flex flex-wrap items-center gap-x-2.5 gap-y-0.5 min-w-0">
            <span class="font-bold text-slate-900">${esc(m.segment)}</span>
            ${m.sent ? `<span class="px-1.5 py-0.5 rounded bg-emerald-100 text-emerald-800 text-[10px] font-bold">Sent ✓</span>` : ""}
            ${m.custom ? `<span class="px-1.5 py-0.5 rounded bg-amber-100 text-amber-800 text-[10px] font-semibold">Custom draft</span>` : ""}
            <span class="text-slate-500 break-all">to ${esc(m.to.map(t => `${t.name} <${t.email}>`).join(", "))}</span>
            <span class="text-slate-700">${esc(m.subject)}</span>
          </div>
          <div class="flex items-center gap-1.5 shrink-0" onclick="event.stopPropagation()">
            <button onclick="ReviewMailer.openDraft('${esc(codeKey(m))}')" class="px-2.5 py-1 rounded-lg border border-slate-200 bg-white hover:bg-slate-100 text-slate-700 text-[11px] font-semibold">Full Draft (${fmt(m.calls)} IDs)</button>
            <button onclick="ReviewMailer.sendOne('${esc(codeKey(m))}', this)" ${p.mail.ready ? "" : "disabled"} class="px-2.5 py-1 rounded-lg ${m.sent ? "bg-slate-200 text-slate-700" : "bg-emerald-600 hover:bg-emerald-700 text-white"} text-[11px] font-bold disabled:opacity-50">${m.sent ? "Resend" : `Send ${esc(m.segment)}`}</button>
          </div>
        </summary>
        <div class="p-3.5 bg-slate-50/40 border-t border-[#EAECF0] space-y-2.5">
          ${renderDraftDocument(m, p.mail.from)}
        </div>
      </details>`).join("");

    out.innerHTML = `
      ${statusBanner}
      ${actionBar}
      <div id="review-send-result"></div>
      ${notesBlock}
      <div class="grid gap-2">${segHtml}</div>
      ${visEmails.length ? `<div class="space-y-2.5 pt-1"><h3 class="text-xs font-bold text-slate-800 uppercase tracking-wider">Email Drafts (${visEmails.length})</h3>${mailHtml}</div>` : ""}`;
    if (window.lucide) window.lucide.createIcons();
  }

  // ---------------------------------------------------------------------------
  // Sending: bulk (filtered or all) & single-segment
  // ---------------------------------------------------------------------------
  async function executeSend(segmentCodes, force, triggerBtn, statusTargetId) {
    const p = R.preview;
    if (!p) return;
    const targetId = statusTargetId || "review-send-result";
    if (triggerBtn) {
      triggerBtn.disabled = true;
      const sp = triggerBtn.querySelector("span");
      if (sp) sp.innerText = "Sending..."; else triggerBtn.innerText = "Sending...";
    }
    let res, body = {};
    try {
      res = await apiWrite("/api/review/send", {
        body: JSON.stringify({ previewId: p.previewId, segmentCodes, force: Boolean(force) })
      });
      body = await res.json().catch(() => ({}));
    } catch (err) {
      renderPreview();
      const outErr = $(targetId);
      if (outErr) outErr.innerHTML = `<p class="text-[11px] text-rose-600">Network error while sending: ${esc(err.message)}</p>`;
      return;
    }

    if (res.status === 409) {
      renderPreview();
      const dupeSet = new Set((body.duplicates || []).map(s => String(s).toLowerCase()));
      const unsentOnly = segmentCodes.filter(c => !dupeSet.has(String(c).toLowerCase()));
      const outDup = $(targetId);
      if (outDup) {
        outDup.innerHTML = `<div class="p-3 rounded-xl bg-amber-50 border border-amber-200 text-[11px] text-amber-900 flex flex-wrap items-center gap-2">
          <span>${esc(body.error)}</span>
          ${unsentOnly.length ? `<button onclick="ReviewMailer._sendList(${esc(JSON.stringify(unsentOnly))}, false, ${esc(JSON.stringify(targetId))})" class="px-2.5 py-1 rounded-lg bg-emerald-600 hover:bg-emerald-700 text-white font-semibold">Send remaining ${unsentOnly.length} unsent</button>` : ""}
          <button onclick="ReviewMailer._sendList(${esc(JSON.stringify(segmentCodes))}, true, ${esc(JSON.stringify(targetId))})" class="px-2.5 py-1 rounded-lg border border-amber-400 bg-white hover:bg-amber-100 text-amber-900 font-semibold">Send again anyway</button>
        </div>`;
      }
      if (window.showToast) showToast("Some segments were already sent today — choose Skip or Send again");
      return;
    }
    if (!res.ok && !body.results) {
      renderPreview();
      const outFail = $(targetId);
      if (outFail) {
        const refreshBtn = res.status === 404 ? ` <button onclick="ReviewMailer.preview()" class="ml-2 px-2.5 py-0.5 rounded-lg border border-slate-300 bg-white hover:bg-slate-50 text-slate-800 font-semibold">Refresh preview</button>` : "";
        outFail.innerHTML = `<div class="p-3 rounded-xl bg-rose-50 border border-rose-200 text-[11px] text-rose-700 flex flex-wrap items-center gap-2"><span>${esc(body.error || `Send failed (HTTP ${res.status})`)}</span>${refreshBtn}</div>`;
      }
      return;
    }

    const sentSet = new Set((body.sentSegments || []).map(String));
    for (const m of p.emails) {
      if (sentSet.has(String(m.segmentCode)) || sentSet.has(codeKey(m))) m.sent = true;
    }
    renderPreview();
    if (R.activeDraftCode) renderDraftModalBody();
    const outRes = $(targetId);
    if (outRes) {
      outRes.innerHTML = `
        <div class="p-3 rounded-xl ${body.failed ? "bg-amber-50 border-amber-200" : "bg-emerald-50 border-emerald-200"} border text-[11px]">
          <div class="font-bold mb-1">${fmt(body.sent)} sent, ${fmt(body.failed)} failed${body.remaining ? ` · ${fmt(body.remaining)} segment email(s) still ready` : ""}</div>
          ${(body.results || []).map(r => `<div>${r.status === "sent" ? "✓" : "✕"} ${esc(r.to)} (${esc(r.segment)}, ${fmt(r.calls)} calls)${r.error ? `: <span class="text-rose-700">${esc(r.error)}</span>` : ""}</div>`).join("")}
        </div>`;
    }
    if (window.showToast && body.sent) showToast(`${body.sent} review email(s) sent`);
  }

  function _sendList(segmentCodes, force, targetId) {
    executeSend(segmentCodes, Boolean(force), null, targetId);
  }

  async function send(force = false) {
    const p = R.preview;
    if (!p) return;
    const targets = force ? filteredEmails() : filteredEmails().filter(m => !m.sent);
    if (!targets.length) return;
    const btn = $("review-send-btn");
    if (!R.confirmAll && !force) {
      R.confirmAll = true;
      btn.querySelector("span").innerText = `Confirm: send ${targets.length} email(s)`;
      btn.classList.replace("bg-emerald-600", "bg-rose-600");
      if (window.showToast) showToast(`Click the red button again to send ${targets.length} email(s)`);
      setTimeout(() => { if (R.confirmAll && btn.isConnected) { R.confirmAll = false; renderPreview(); } }, 15000);
      return;
    }
    R.confirmAll = false;
    await executeSend(targets.map(codeKey), force, btn, "review-send-result");
  }

  async function sendOne(segmentCode, btn) {
    const p = R.preview;
    if (!p) return;
    const m = p.emails.find(x => codeKey(x) === segmentCode);
    if (!m) return;
    const force = Boolean(m.sent);
    if (btn && btn.dataset.armed !== "1") {
      btn.dataset.armed = "1";
      btn.innerText = force ? "Confirm resend" : "Confirm send";
      btn.classList.remove("bg-emerald-600", "bg-slate-100", "bg-slate-200");
      btn.classList.add("bg-rose-600", "text-white");
      setTimeout(() => { if (btn.isConnected && btn.dataset.armed === "1") { btn.dataset.armed = ""; renderPreview(); } }, 15000);
      return;
    }
    if (btn) btn.dataset.armed = "";
    await executeSend([segmentCode], force, btn, "review-send-result");
  }

  // ---------------------------------------------------------------------------
  // Full Email Draft & Call IDs Preview Modal (+ inline Draft Edit)
  // ---------------------------------------------------------------------------
  function renderDraftModalBody() {
    const p = R.preview, code = R.activeDraftCode;
    if (!p || !code) return;
    const m = p.emails.find(x => codeKey(x) === code);
    if (!m) return;
    const ids = uniqueCallIds(m);
    const df = m.draftFields || {};
    $("draft-modal-title").innerText = `Email Draft Preview — ${m.segment}`;
    const badge = $("draft-modal-badge");
    badge.className = `px-2 py-0.5 rounded-md text-[10px] font-bold ${m.sent ? "bg-emerald-100 text-emerald-800" : "bg-indigo-100 text-indigo-800"}`;
    badge.innerText = m.sent ? "Sent ✓" : m.custom ? "Edited · Ready" : "Ready to send";
    $("draft-modal-meta").innerHTML = `To: <strong>${esc(m.to.map(t => `${t.name} <${t.email}>`).join(", "))}</strong> · ${fmt(m.calls)} call(s) (${fmt(ids.length)} unique Call IDs)`;
    const editToggle = $("draft-modal-edit-toggle");
    if (editToggle) editToggle.innerText = R.draftEditMode ? "Back to preview" : "Quick draft tweak";

    if (R.draftEditMode) {
      $("draft-modal-body").innerHTML = `
        <div class="bg-white border border-[#EAECF0] rounded-xl p-4 space-y-3 text-xs">
          <div class="flex flex-wrap items-center justify-between gap-2 pb-2 border-b border-slate-100">
            <span class="font-bold text-slate-800">Editing draft for ${esc(m.segment)} (only affects this email)</span>
            ${m.custom ? `<button onclick="ReviewMailer.resetDraftEdit()" class="text-[11px] text-rose-700 hover:underline font-semibold">Reset to format default</button>` : ""}
          </div>
          <div><label class="block text-[11px] font-bold text-slate-700 mb-1">Subject</label><input id="de-subject" type="text" maxlength="240" value="${esc(df.subject || m.subject)}" class="w-full px-3 py-1.5 border border-[#EAECF0] rounded-lg"></div>
          <div class="grid grid-cols-1 md:grid-cols-2 gap-3">
            <div><label class="block text-[11px] font-bold text-slate-700 mb-1">Greeting</label><input id="de-greeting" type="text" maxlength="120" value="${esc(df.greeting || "")}" class="w-full px-3 py-1.5 border border-[#EAECF0] rounded-lg"></div>
            <div><label class="block text-[11px] font-bold text-slate-700 mb-1">Table layout</label>
              <select id="de-table-mode" class="w-full px-3 py-1.5 border border-[#EAECF0] rounded-lg bg-white">
                <option value="grouped" ${df.tableMode !== "per_call" ? "selected" : ""}>Grouped by Parameter &amp; QA</option>
                <option value="per_call" ${df.tableMode === "per_call" ? "selected" : ""}>One row per Call (with Agent)</option>
              </select></div>
          </div>
          <div><label class="block text-[11px] font-bold text-slate-700 mb-1">Opening paragraph</label><textarea id="de-intro" rows="2" maxlength="1200" class="w-full px-3 py-1.5 border border-[#EAECF0] rounded-lg">${esc(df.intro || "")}</textarea></div>
          <div><label class="block text-[11px] font-bold text-slate-700 mb-1">Instructions / Ask</label><textarea id="de-ask" rows="2" maxlength="1200" class="w-full px-3 py-1.5 border border-[#EAECF0] rounded-lg">${esc(df.ask || "")}</textarea></div>
          <div><label class="block text-[11px] font-bold text-slate-700 mb-1">Additional highlighted note (optional)</label><textarea id="de-note" rows="2" maxlength="800" class="w-full px-3 py-1.5 border border-[#EAECF0] rounded-lg">${esc(df.note || "")}</textarea></div>
          <div class="flex flex-wrap gap-4">
            <label class="flex items-center gap-2 font-semibold text-slate-700"><input id="de-show-top" type="checkbox" ${df.showTopParameters !== false ? "checked" : ""}> Include Top Parameters summary</label>
            <label class="flex items-center gap-2 font-semibold text-slate-700"><input id="de-show-split" type="checkbox" ${df.showQaSplit !== false ? "checked" : ""}> Include Calls per QA split</label>
          </div>
          <div><label class="block text-[11px] font-bold text-slate-700 mb-1">Closing &amp; Signature</label><textarea id="de-closing" rows="2" maxlength="240" class="w-full px-3 py-1.5 border border-[#EAECF0] rounded-lg">${esc(df.closing || "")}</textarea></div>
          <div class="flex justify-end gap-2 pt-1">
            <button onclick="ReviewMailer.toggleDraftEdit()" class="px-3 py-1.5 rounded-xl border border-slate-200 text-xs font-semibold">Cancel</button>
            <button onclick="ReviewMailer.saveDraftEdit()" class="px-4 py-1.5 rounded-xl bg-[#0F172A] text-white text-xs font-bold">Apply changes to preview</button>
          </div>
        </div>`;
    } else {
      $("draft-modal-body").innerHTML = `
        <div class="bg-white border border-[#EAECF0] rounded-xl p-3">
          <div class="flex items-center justify-between mb-1.5">
            <span class="text-[11px] font-bold text-slate-700">Call IDs included in this email (${fmt(ids.length)})</span>
          </div>
          <div class="font-mono text-[11px] text-slate-700 max-h-24 overflow-y-auto bg-slate-50 border border-slate-100 rounded-lg p-2 break-all">${ids.map(esc).join(", ") || "None"}</div>
        </div>
        ${renderDraftDocument(m, p.mail.from)}`;
    }

    const sendBtn = $("draft-modal-send-btn");
    if (sendBtn) {
      sendBtn.disabled = !p.mail.ready;
      sendBtn.dataset.armed = "";
      sendBtn.className = "px-4 py-1.5 rounded-xl bg-emerald-600 hover:bg-emerald-700 text-white text-xs font-bold flex items-center gap-1.5 disabled:opacity-50";
      sendBtn.querySelector("span").innerText = m.sent ? "Send again" : `Send ${m.segment} email`;
    }
    if (window.lucide) window.lucide.createIcons();
  }

  function openDraft(segmentCode) {
    R.activeDraftCode = segmentCode;
    R.draftEditMode = false;
    $("draft-modal-status").innerHTML = "";
    renderDraftModalBody();
    $("review-draft-modal").classList.remove("hidden");
  }

  function closeDraft() {
    R.activeDraftCode = null;
    R.draftEditMode = false;
    $("review-draft-modal").classList.add("hidden");
  }

  function toggleDraftEdit() {
    R.draftEditMode = !R.draftEditMode;
    renderDraftModalBody();
  }

  async function saveDraftEdit() {
    const p = R.preview, code = R.activeDraftCode;
    if (!p || !code) return;
    const payload = {
      segmentCode: code,
      subject: $("de-subject").value,
      greeting: $("de-greeting").value,
      intro: $("de-intro").value,
      ask: $("de-ask").value,
      note: $("de-note").value,
      closing: $("de-closing").value,
      showTopParameters: $("de-show-top").checked,
      showQaSplit: $("de-show-split").checked,
      tableMode: $("de-table-mode").value
    };
    const res = await apiWrite(`/api/review/preview/${encodeURIComponent(p.previewId)}/email`, { body: JSON.stringify(payload) });
    const body = await res.json().catch(() => ({}));
    if (!res.ok) {
      const refreshBtn = res.status === 404 ? ` <button onclick="ReviewMailer.closeDraft(); ReviewMailer.preview()" class="ml-2 underline font-semibold text-slate-800">Refresh preview</button>` : "";
      $("draft-modal-status").innerHTML = `<span class="text-rose-600">${esc(body.error || "Could not update draft")}</span>${refreshBtn}`;
      return;
    }
    const idx = p.emails.findIndex(x => codeKey(x) === code);
    if (idx >= 0) p.emails[idx] = body.email;
    R.draftEditMode = false;
    renderDraftModalBody();
    renderPreview();
    $("draft-modal-status").innerHTML = `<span class="text-emerald-700 font-semibold">Updated draft for ${esc(body.email.segment)}.</span>`;
  }

  async function resetDraftEdit() {
    const p = R.preview, code = R.activeDraftCode;
    if (!p || !code) return;
    const res = await apiWrite(`/api/review/preview/${encodeURIComponent(p.previewId)}/email`, { body: JSON.stringify({ segmentCode: code, reset: true }) });
    const body = await res.json().catch(() => ({}));
    if (!res.ok) return;
    const idx = p.emails.findIndex(x => codeKey(x) === code);
    if (idx >= 0) p.emails[idx] = body.email;
    R.draftEditMode = false;
    renderDraftModalBody();
    renderPreview();
    $("draft-modal-status").innerHTML = `<span class="text-slate-600">Reset to format template default.</span>`;
  }

  async function copyDraftCallIds() {
    const p = R.preview, code = R.activeDraftCode;
    const m = p && p.emails.find(x => codeKey(x) === code);
    if (!m) return;
    const text = uniqueCallIds(m).join("\n");
    try {
      await navigator.clipboard.writeText(text);
      $("draft-modal-status").innerHTML = `<span class="text-emerald-700 font-semibold">Copied ${fmt(uniqueCallIds(m).length)} Call ID(s) to clipboard.</span>`;
    } catch {
      $("draft-modal-status").innerText = text;
    }
  }

  async function sendFromDraft() {
    const p = R.preview, code = R.activeDraftCode;
    const m = p && p.emails.find(x => codeKey(x) === code);
    if (!m) return;
    const btn = $("draft-modal-send-btn");
    if (btn && btn.dataset.armed !== "1") {
      btn.dataset.armed = "1";
      btn.classList.replace("bg-emerald-600", "bg-rose-600");
      btn.querySelector("span").innerText = `Confirm: send to ${m.to.length} QA(s)`;
      return;
    }
    if (btn) btn.dataset.armed = "";
    await executeSend([code], Boolean(m.sent), btn, "draft-modal-status");
  }

  // ---------------------------------------------------------------------------
  // Reusable Email Format Template Editor (#review-template-modal)
  // ---------------------------------------------------------------------------
  function setTplMsg(text, tone) {
    const el = $("tpl-msg");
    if (!el) return;
    el.className = `text-[11px] min-h-[16px] flex-1 ${tone === "error" ? "text-rose-600" : tone === "ok" ? "text-emerald-700" : "text-amber-700"}`;
    el.innerText = text || "";
  }

  function fillTemplateForm(t) {
    if (!t) return;
    $("tpl-subject").value = t.subject || "";
    $("tpl-greeting").value = t.greeting || "";
    $("tpl-table-mode").value = t.tableMode === "per_call" ? "per_call" : "grouped";
    $("tpl-intro").value = t.intro || "";
    $("tpl-ask").value = t.ask || "";
    $("tpl-note").value = t.note || "";
    $("tpl-show-top").checked = t.showTopParameters !== false;
    $("tpl-top-label").value = t.topParametersLabel || "";
    $("tpl-show-split").checked = t.showQaSplit !== false;
    $("tpl-split-label").value = t.qaSplitLabel || "";
    $("tpl-col-param").value = t.colParameter || "Parameter";
    $("tpl-col-calls").value = t.colCallIds || "Call IDs";
    $("tpl-col-seg").value = t.colSegment || "Segment";
    $("tpl-col-agent").value = t.colAgent || "Agent";
    $("tpl-col-qa").value = t.colQaName || "QA name";
    $("tpl-closing").value = t.closing || "";
  }

  function readTemplateForm() {
    return {
      subject: $("tpl-subject").value,
      greeting: $("tpl-greeting").value,
      tableMode: $("tpl-table-mode").value,
      intro: $("tpl-intro").value,
      ask: $("tpl-ask").value,
      note: $("tpl-note").value,
      showTopParameters: $("tpl-show-top").checked,
      topParametersLabel: $("tpl-top-label").value,
      showQaSplit: $("tpl-show-split").checked,
      qaSplitLabel: $("tpl-split-label").value,
      colParameter: $("tpl-col-param").value,
      colCallIds: $("tpl-col-calls").value,
      colSegment: $("tpl-col-seg").value,
      colAgent: $("tpl-col-agent").value,
      colQaName: $("tpl-col-qa").value,
      closing: $("tpl-closing").value
    };
  }

  const DEFAULT_VARS = [
    { key: "segment", label: "{{segment}}", desc: "Segment name (e.g. O3 Male)" },
    { key: "segment_code", label: "{{segment_code}}", desc: "Raw group_code" },
    { key: "date", label: "{{date}}", desc: "Formatted date (e.g. 1 December 2026)" },
    { key: "iso_date", label: "{{iso_date}}", desc: "ISO date (2026-12-01)" },
    { key: "calls", label: "{{calls}}", desc: "Failed call count" },
    { key: "calls_word", label: "{{calls_word}}", desc: "\"call\" or \"calls\"" },
    { key: "top_count", label: "{{top_count}}", desc: "Count of top parameters" },
    { key: "top_parameters", label: "{{top_parameters}}", desc: "Top failing parameters + Fail %" },
    { key: "qa_split", label: "{{qa_split}}", desc: "Calls per QA split" },
    { key: "due_by", label: "{{due_by}}", desc: "Review due-by text" },
    { key: "sender", label: "{{sender}}", desc: "Sender name" }
  ];

  function tplNormKey(seg) {
    const s = String(seg || "").trim();
    if (!s || s === "all" || s === "__all__") return "all";
    const c = s.toUpperCase();
    let m = c.match(/^O(\d+)\+?_?(MALE|FEMALE)/);
    if (m) return `o${m[1]}${m[2].toLowerCase()}`;
    m = c.match(/^PC_?(MALE|FEMALE)/);
    if (m) return `pc${m[1].toLowerCase()}`;
    m = c.match(/^PRE_?SALES_?(MALE|FEMALE)/);
    if (m) return `presales${m[1].toLowerCase()}`;
    return normSeg(s);
  }

  function templateScopeOptions() {
    const bundle = R.templateBundle || { default: R.template || R.templateDefaults, bySegment: {} };
    const bySeg = bundle.bySegment || {};
    const list = [];
    const seen = new Set();
    const add = (value, label) => {
      const k = tplNormKey(value);
      if (!k || k === "all" || seen.has(k)) return;
      seen.add(k);
      list.push({ value, label, custom: Boolean(bySeg[k]) });
    };
    for (const s of (R.segmentsMeta || [])) add(s.code || s.label, s.label || s.code);
    for (const s of DEFAULT_SEGMENTS) add(s, s);
    for (const q of (R.recipients || [])) for (const s of (q.segments || [])) add(s, s);
    return list;
  }

  function renderTemplateScopeDropdown(selectedScope) {
    const sel = $("tpl-scope");
    if (!sel) return;
    const bundle = R.templateBundle || { default: R.template || R.templateDefaults, bySegment: {} };
    const customCount = Object.keys(bundle.bySegment || {}).length;
    const opts = templateScopeOptions();
    sel.innerHTML = `<option value="all">All segments (applies to every segment)${customCount ? ` — ${customCount} custom` : ""}</option>` +
      opts.map(o => `<option value="${esc(o.value)}">${esc(o.label)}${o.custom ? " ★ Custom" : ""}</option>`).join("");
    const targetNorm = tplNormKey(selectedScope);
    let matched = "all";
    if (targetNorm !== "all") {
      const hit = opts.find(o => tplNormKey(o.value) === targetNorm);
      matched = hit ? hit.value : selectedScope;
      if (!hit && selectedScope) sel.innerHTML += `<option value="${esc(selectedScope)}">${esc(selectedScope)}</option>`;
    }
    sel.value = matched;
    R.templateScope = matched;
    updateTemplateScopeBadge();
  }

  function updateTemplateScopeBadge() {
    const badge = $("tpl-scope-badge");
    if (!badge) return;
    const bundle = R.templateBundle || { default: R.template || R.templateDefaults, bySegment: {} };
    const k = tplNormKey(R.templateScope);
    if (k === "all") {
      const n = Object.keys(bundle.bySegment || {}).length;
      badge.className = "text-[11px] font-semibold text-indigo-700";
      badge.innerText = n ? `Saving updates ALL segments (replaces ${n} segment-specific override${n === 1 ? "" : "s"})` : "Shared format for every segment";
    } else if (bundle.bySegment && bundle.bySegment[k]) {
      badge.className = "text-[11px] font-semibold text-amber-700";
      badge.innerText = "Custom format for this segment (click Reset default to inherit All segments)";
    } else {
      badge.className = "text-[11px] font-semibold text-slate-600";
      badge.innerText = "Currently using the \"All segments\" format — editing here customizes only this segment";
    }
  }

  function onTemplateScopeChange(scope) {
    R.templateScope = scope || "all";
    const bundle = R.templateBundle || { default: R.template || R.templateDefaults, bySegment: {} };
    const k = tplNormKey(R.templateScope);
    const t = k !== "all" && bundle.bySegment && bundle.bySegment[k] ? bundle.bySegment[k] : (bundle.default || R.templateDefaults);
    fillTemplateForm(t);
    updateTemplateScopeBadge();
    setTplMsg("", "warn");
  }

  function renderVariablesBar() {
    const bar = $("tpl-vars-bar");
    if (!bar) return;
    const vars = (R.templateVariables && R.templateVariables.length) ? R.templateVariables : DEFAULT_VARS;
    bar.innerHTML = vars.map(v =>
      `<button type="button" onmousedown="event.preventDefault()" onclick="ReviewMailer.insertVariable('${esc(v.key)}')" title="${esc(v.desc)}" class="px-2 py-0.5 rounded-md bg-white border border-indigo-200 hover:bg-indigo-100 hover:border-indigo-300 text-[11px] font-mono text-indigo-900 transition">${esc(v.label)}</button>`
    ).join("");
  }

  function wireTemplateFieldTracking() {
    const modal = $("review-template-modal");
    if (!modal || modal.dataset.tracked === "1") return;
    modal.dataset.tracked = "1";
    modal.addEventListener("focusin", e => {
      const el = e.target;
      if (el && (el.tagName === "TEXTAREA" || (el.tagName === "INPUT" && el.type === "text")) && el.id && el.id.startsWith("tpl-")) {
        R.lastTplField = el;
      }
    });
  }

  function insertVariable(key) {
    const token = `{{${key}}}`;
    const el = (R.lastTplField && R.lastTplField.isConnected) ? R.lastTplField : $("tpl-intro");
    if (!el) return;
    const start = typeof el.selectionStart === "number" ? el.selectionStart : el.value.length;
    const end = typeof el.selectionEnd === "number" ? el.selectionEnd : el.value.length;
    el.value = el.value.slice(0, start) + token + el.value.slice(end);
    el.focus();
    const pos = start + token.length;
    try { el.setSelectionRange(pos, pos); } catch { /* ignore */ }
  }

  async function openTemplateEditor(scope = "all") {
    await loadTemplate();
    wireTemplateFieldTracking();
    renderVariablesBar();
    renderTemplateScopeDropdown(scope || "all");
    onTemplateScopeChange(R.templateScope || "all");
    R.lastTplField = $("tpl-intro");
    if (!R.persistent && R.templateSource === "saved_temporary") {
      setTplMsg("Saved on server & this browser. For permanent cross-device sharing, set STATE_GIST_ID + GITHUB_STATE_TOKEN (or Copy for Render) in Render.", "warn");
    } else if (R.persistent) {
      setTplMsg("Saved permanently — shared across all devices and restarts.", "ok");
    }
    $("review-template-modal").classList.remove("hidden");
  }

  function closeTemplateEditor() { $("review-template-modal").classList.add("hidden"); }

  async function saveTemplateEditor() {
    const tpl = readTemplateForm();
    const scope = R.templateScope || "all";
    const res = await apiWrite("/api/review/template", { body: JSON.stringify({ scope, template: tpl }) });
    const body = await res.json().catch(() => ({}));
    if (!res.ok) return setTplMsg(body.error || "Could not save format", "error");
    R.templateBundle = body.bundle || { default: body.template, bySegment: {} };
    R.template = R.templateBundle.default || body.template;
    R.templateSource = body.source;
    R.persistent = Boolean(body.persistent);
    if (!R.persistent) writeLS(LS_TPL_KEY, R.templateBundle);
    renderTemplateScopeDropdown(scope);
    setTplMsg(
      scope === "all"
        ? (R.persistent ? "Saved format for all segments permanently." : "Saved format for all segments.")
        : (R.persistent ? "Saved custom format for this segment permanently." : "Saved custom format for this segment."),
      "ok"
    );
    if (R.preview) {
      const activeCode = R.activeDraftCode;
      await preview();
      if (activeCode) { R.activeDraftCode = activeCode; renderDraftModalBody(); }
    }
    setTimeout(closeTemplateEditor, 700);
  }

  async function resetTemplateEditor() {
    const scope = R.templateScope || "all";
    const res = await apiWrite("/api/review/template", { body: JSON.stringify({ scope, reset: true }) });
    const body = await res.json().catch(() => ({}));
    if (!res.ok) return;
    R.templateBundle = body.bundle || { default: body.template, bySegment: {} };
    R.template = R.templateBundle.default || body.template;
    R.templateSource = body.source;
    if (!R.persistent) writeLS(LS_TPL_KEY, scope === "all" ? null : R.templateBundle);
    renderTemplateScopeDropdown(scope);
    onTemplateScopeChange(scope);
    setTplMsg(scope === "all" ? "Reset all segments to factory default." : "Reset this segment back to the All segments format.", "ok");
    if (R.preview) {
      const activeCode = R.activeDraftCode;
      await preview();
      if (activeCode) { R.activeDraftCode = activeCode; renderDraftModalBody(); }
    }
  }

  async function copyTemplateEnv() {
    const json = JSON.stringify(R.templateBundle || { default: readTemplateForm(), bySegment: {} });
    try {
      await navigator.clipboard.writeText(json);
      setTplMsg("Copied REVIEW_EMAIL_TEMPLATE JSON — paste into Render Environment to persist across restarts.", "ok");
    } catch {
      setTplMsg(json, "warn");
    }
  }

  // ---------------------------------------------------------------------------
  // QA list editor (QA mapping by segment)
  // ---------------------------------------------------------------------------
  const DEFAULT_SEGMENTS = ["PC Male", "PC Female", "O1 Male", "O1 Female", "O2 Male", "O2 Female", "O3 Male", "O3 Female", "O4 Male", "O4 Female", "O5 Male", "O5 Female", "Presales Male", "Presales Female"];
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

  function collectRecipientsFromMap() {
    readInputs();
    const byEmail = new Map();
    for (const m of MAP) for (const q of m.qas) {
      if (!q.name && !q.email) continue;
      if (!q.name || !q.email) throw new Error(`${m.segment}: every QA needs both a name and an email.`);
      const k = q.email.toLowerCase();
      if (!byEmail.has(k)) byEmail.set(k, { name: q.name, email: q.email, segments: [] });
      if (!byEmail.get(k).segments.includes(m.segment)) byEmail.get(k).segments.push(m.segment);
    }
    return [...byEmail.values()];
  }

  function renderMap() {
    const input = "px-2 py-1 border border-[#EAECF0] rounded-md text-xs w-full";
    $("qa-map-segments").innerHTML = MAP.map((m, i) => `
      <div data-seg="${i}" data-segname="${esc(normSeg(m.segment))}" class="border border-[#EAECF0] rounded-xl p-3">
        <div class="flex items-center justify-between mb-2">
          <div class="text-xs font-bold text-slate-900">${esc(m.segment)} <span class="font-normal text-slate-500">(${m.qas.filter(q => q.email).length} QA${m.qas.filter(q => q.email).length === 1 ? "" : "s"})</span></div>
          <button onclick="ReviewMailer.addQa(${i})" class="px-2 py-0.5 rounded-md border border-slate-200 text-[11px] font-semibold hover:bg-slate-50">+ Add QA</button>
        </div>
        ${m.qas.length ? m.qas.map((q, j) => `
          <div data-row="${j}" class="grid grid-cols-[1fr_1.4fr_auto] gap-2 mb-1.5">
            <input data-f="name" type="text" maxlength="80" placeholder="QA name" value="${esc(q.name)}" class="${input}">
            <input data-f="email" type="email" maxlength="120" placeholder="name@traya.health" value="${esc(q.email)}" class="${input}">
            <button onclick="ReviewMailer.removeQa(${i},${j})" class="px-2 text-slate-400 hover:text-rose-600 text-sm" aria-label="Remove">×</button>
          </div>`).join("") : '<p class="text-[11px] text-slate-400">No QA yet. This segment is skipped unless you add a QA here.</p>'}
      </div>`).join("");
  }

  function setMsg(text, tone) {
    const msg = $("qa-list-msg");
    msg.className = `text-[11px] min-h-[16px] flex-1 min-w-[200px] ${tone === "error" ? "text-rose-600" : tone === "ok" ? "text-emerald-700" : "text-amber-700"}`;
    msg.innerText = text || "";
  }

  async function openQaList(focusSegment) {
    await loadRecipients();
    MAP = mapFromRecipients(R.recipients);
    if (focusSegment) {
      const idx = MAP.findIndex(m => normSeg(m.segment) === normSeg(focusSegment));
      if (idx >= 0 && MAP[idx].qas.length === 0) MAP[idx].qas.push({ name: "", email: "" });
    }
    renderMap();
    $("qa-list-text").value = R.recipients.map(q => `${q.name}, ${q.email}, ${q.segments.join("; ")}`).join("\n");
    setMsg(SOURCE_NOTE[R.source] || "", "warn");
    $("qa-list-modal").classList.remove("hidden");
    if (focusSegment) {
      const card = document.querySelector(`#qa-map-segments [data-segname="${normSeg(focusSegment)}"]`);
      if (card) { card.scrollIntoView({ block: "center" }); card.classList.add("ring-2", "ring-indigo-400"); }
    }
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

  async function copyQaEnv() {
    let list;
    try { list = collectRecipientsFromMap(); } catch (err) { return setMsg(err.message, "error"); }
    const envVal = list.map(q => `${q.name}, ${q.email}, ${q.segments.join("; ")}`).join(" | ");
    try {
      await navigator.clipboard.writeText(envVal);
      setMsg("Copied QA_RECIPIENTS value — paste into Render -> Environment -> QA_RECIPIENTS so it persists for all users.", "ok");
    } catch {
      $("qa-list-text").value = envVal;
      setMsg("Generated QA_RECIPIENTS value in the box above — copy and paste into Render Environment.", "warn");
    }
  }

  async function saveQaList() {
    let list;
    try { list = collectRecipientsFromMap(); } catch (err) { return setMsg(err.message, "error"); }
    const res = await apiWrite("/api/review/recipients", { body: JSON.stringify({ recipients: list }) });
    const body = await res.json().catch(() => ({}));
    if (!res.ok) return setMsg(body.error || "Could not save", "error");
    R.recipients = body.recipients;
    R.source = body.source;
    R.persistent = Boolean(body.persistent);
    MAP = mapFromRecipients(R.recipients);
    renderMap();
    if (!R.persistent) writeLS(LS_QA_KEY, R.recipients.length ? R.recipients : null);
    $("qa-list-text").value = R.recipients.map(q => `${q.name}, ${q.email}, ${q.segments.join("; ")}`).join("\n");
    const c = $("review-qa-count"); if (c) c.innerText = `(${R.recipients.length})`;
    setMsg(`Saved ${R.recipients.length} QA(s).` + (SOURCE_NOTE[R.source] ? " " + SOURCE_NOTE[R.source] : ""), R.source === "saved_temporary" ? "warn" : "ok");
    if (R.preview) await preview();
    if (R.source !== "saved_temporary") setTimeout(closeQaList, 900);
  }

  // ---------------------------------------------------------------------------
  // Send Log modal (#review-log-modal)
  // ---------------------------------------------------------------------------
  function formatIst(iso) {
    if (!iso) return "-";
    try {
      return new Date(iso).toLocaleString("en-IN", { timeZone: "Asia/Kolkata", day: "2-digit", month: "short", year: "numeric", hour: "2-digit", minute: "2-digit", hour12: true });
    } catch { return String(iso); }
  }

  function renderLog() {
    const body = $("review-log-body");
    const countEl = $("review-log-count");
    if (!body) return;
    const statusFilter = $("review-log-status") ? $("review-log-status").value : "";
    const q = ($("review-log-search") ? $("review-log-search").value : "").trim().toLowerCase();
    const rows = (R.log || []).filter(item => {
      if (statusFilter && item.status !== statusFilter) return false;
      if (!q) return true;
      return `${item.segment || ""} ${item.segmentCode || ""} ${item.date || ""} ${item.to || ""} ${item.error || ""}`.toLowerCase().includes(q);
    });
    if (countEl) countEl.innerText = `Showing ${fmt(rows.length)} of ${fmt((R.log || []).length)} logged send(s)`;
    if (!rows.length) {
      body.innerHTML = `<p class="text-xs text-slate-500 text-center py-8">${(R.log || []).length ? "No log entries match your filter." : "No review emails have been logged yet."}</p>`;
      return;
    }
    body.innerHTML = `
      <div class="overflow-x-auto border border-[#EAECF0] rounded-xl">
        <table class="w-full text-left border-collapse text-[11px]">
          <thead class="bg-slate-50 text-slate-600 border-b border-[#EAECF0]">
            <tr>
              <th class="px-3 py-2 font-semibold whitespace-nowrap">Sent at (IST)</th>
              <th class="px-3 py-2 font-semibold whitespace-nowrap">Review day</th>
              <th class="px-3 py-2 font-semibold">Segment</th>
              <th class="px-3 py-2 font-semibold">Recipients</th>
              <th class="px-3 py-2 font-semibold text-right">Calls</th>
              <th class="px-3 py-2 font-semibold">Status</th>
            </tr>
          </thead>
          <tbody class="divide-y divide-slate-100">
            ${rows.map(r => `
              <tr class="align-top bg-white">
                <td class="px-3 py-2 text-slate-600 whitespace-nowrap">${esc(formatIst(r.at))}</td>
                <td class="px-3 py-2 font-mono text-slate-700 whitespace-nowrap">${esc(r.date || "-")}</td>
                <td class="px-3 py-2 font-semibold text-slate-900 whitespace-nowrap">${esc(r.segment || r.segmentCode || "-")}</td>
                <td class="px-3 py-2 text-slate-700 break-all">${esc(r.to || "-")}</td>
                <td class="px-3 py-2 text-right tabular-nums text-slate-700">${fmt(r.calls)}</td>
                <td class="px-3 py-2">
                  ${r.status === "sent"
                    ? `<span class="px-2 py-0.5 rounded bg-emerald-100 text-emerald-800 text-[10px] font-bold">Sent</span>`
                    : `<span class="px-2 py-0.5 rounded bg-rose-100 text-rose-800 text-[10px] font-bold">Failed</span>`}
                  ${r.error ? `<div class="text-[10px] text-rose-700 mt-1 break-words">${esc(r.error)}</div>` : ""}
                </td>
              </tr>`).join("")}
          </tbody>
        </table>
      </div>`;
  }

  async function loadLog() {
    const body = $("review-log-body");
    if (body) body.innerHTML = `<p class="text-xs text-slate-500 text-center py-8">Loading send log...</p>`;
    const res = await api("/api/review/log");
    if (!res.ok) {
      if (body) body.innerHTML = `<p class="text-xs text-rose-600 text-center py-8">Could not load send log (HTTP ${res.status}).</p>`;
      return;
    }
    const data = await res.json().catch(() => ({}));
    R.log = Array.isArray(data.log) ? data.log : [];
    renderLog();
  }

  function openLog() {
    $("review-log-modal").classList.remove("hidden");
    loadLog();
  }

  function closeLog() {
    $("review-log-modal").classList.add("hidden");
  }

  window.ReviewMailer = {
    disconnectGmail, addQa, removeQa, addSegment, applyPaste, copyQaEnv,
    onAnalysis, onShow, preview, setPreviewFilter, send, sendOne, _sendList,
    openDraft, closeDraft, toggleDraftEdit, saveDraftEdit, resetDraftEdit, copyDraftCallIds, sendFromDraft,
    openTemplateEditor, closeTemplateEditor, saveTemplateEditor, resetTemplateEditor, copyTemplateEnv, onTemplateScopeChange, insertVariable,
    openLog, closeLog, loadLog, renderLog,
    openQaList, closeQaList, saveQaList, _state: R
  };
})();
