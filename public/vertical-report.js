// Daily Vertical Accuracy Report modal (Admin only, inside Accuracy (Vertical) tab).
// Uses esc(), api(), apiWrite(), and showToast() from app.js.
(function () {
  const V = {
    config: null,
    dates: [],
    todayIst: "",
    mail: null,
    persistent: false,
    alreadySentToday: false,
    preview: null,
    log: [],
    recipients: [] // working copy in modal: [{ name, email, type }]
  };

  const $ = id => document.getElementById(id);
  const fmt = n => Number(n || 0).toLocaleString("en-IN");
  const fmtR = v => (v === null || v === undefined ? "N/A" : `${Number(v).toFixed(1)}%`);

  function setMsg(text, tone = "info") {
    const el = $("vr-status-msg");
    if (!el) return;
    el.className = `text-xs min-h-[16px] flex-1 ${tone === "error" ? "text-rose-600 font-semibold" : tone === "ok" ? "text-emerald-700 font-semibold" : "text-amber-700"}`;
    el.innerText = text || "";
  }

  function renderMailAndScheduleBanner() {
    const el = $("vr-mail-status");
    if (!el) return;
    const m = V.mail || {};
    const cfg = V.config || {};
    const sch = cfg.schedule || { enabled: true, hourIst: 20, minuteIst: 0 };
    const hh = String(sch.hourIst).padStart(2, "0");
    const mm = String(sch.minuteIst).padStart(2, "0");

    const mailLine = m.ready
      ? `Sends from <strong>${esc(m.from)}</strong> via ${{ gmail_oauth: "Gmail (signed in)", gmail_api: "Gmail API", smtp: "SMTP" }[m.transport] || esc(m.transport)}.`
      : `<span class="text-rose-700 font-semibold">Gmail is not connected yet.</span> <button onclick="VerticalReport.close(); switchView('review');" class="underline text-indigo-700 font-semibold ml-1">Connect Gmail in Daily Fail Review →</button>`;

    const persistLine = V.persistent
      ? `<span class="text-emerald-700 font-semibold">Saved permanently across devices &amp; restarts</span>`
      : `<span class="text-amber-700">Ephemeral disk (set STATE_GIST_ID on Render for cross-device persistence)</span>`;

    const schBadge = sch.enabled
      ? (V.alreadySentToday
          ? `<span class="px-2 py-0.5 rounded-md bg-emerald-100 text-emerald-800 text-[11px] font-bold">Auto ${hh}:${mm} IST · Sent today ✓</span>`
          : `<span class="px-2 py-0.5 rounded-md bg-indigo-100 text-indigo-800 text-[11px] font-bold">Auto ${hh}:${mm} IST · Active</span>`)
      : `<span class="px-2 py-0.5 rounded-md bg-slate-100 text-slate-600 text-[11px] font-semibold">Auto schedule paused</span>`;

    el.innerHTML = `
      <div class="flex flex-wrap items-center justify-between gap-2">
        <div class="text-xs text-slate-700">${mailLine} <span class="mx-1 text-slate-300">|</span> ${persistLine}</div>
        <div>${schBadge}</div>
      </div>`;
  }

  function readRecipientsFromDom() {
    const rows = document.querySelectorAll("#vr-recipients-list [data-vr-row]");
    const list = [];
    rows.forEach(row => {
      const name = row.querySelector("[data-f=name]").value.trim();
      const email = row.querySelector("[data-f=email]").value.trim();
      const type = row.querySelector("[data-f=type]").value;
      if (!name && !email) return;
      list.push({ name: name || email.split("@")[0], email, type });
    });
    V.recipients = list;
    return list;
  }

  function renderRecipients() {
    const box = $("vr-recipients-list");
    if (!box) return;
    if (!V.recipients.length) {
      box.innerHTML = `<p class="text-xs text-slate-500 py-2">No recipients added yet. Click <strong>+ Add person</strong> to add Direct (To), CC, or BCC recipients.</p>`;
      return;
    }
    const cls = "px-2.5 py-1.5 border border-[#EAECF0] rounded-lg text-xs bg-white";
    box.innerHTML = V.recipients.map((r, i) => `
      <div data-vr-row="${i}" class="grid grid-cols-1 sm:grid-cols-[1fr_1.4fr_115px_auto] gap-2 items-center">
        <input data-f="name" type="text" maxlength="80" placeholder="Name" value="${esc(r.name)}" class="${cls}">
        <input data-f="email" type="email" maxlength="200" placeholder="email@traya.health" value="${esc(r.email)}" class="${cls}">
        <select data-f="type" class="${cls} font-semibold text-slate-700">
          <option value="to" ${r.type === "to" ? "selected" : ""}>Direct (To)</option>
          <option value="cc" ${r.type === "cc" ? "selected" : ""}>CC</option>
          <option value="bcc" ${r.type === "bcc" ? "selected" : ""}>BCC</option>
        </select>
        <button type="button" onclick="VerticalReport.removeRecipient(${i})" class="px-2 py-1 text-slate-400 hover:text-rose-600 text-base leading-none" title="Remove person" aria-label="Remove">×</button>
      </div>`).join("");
  }

  function addRecipient() {
    readRecipientsFromDom();
    V.recipients.push({ name: "", email: "", type: "to" });
    renderRecipients();
    const rows = document.querySelectorAll("#vr-recipients-list [data-vr-row]");
    const last = rows[rows.length - 1];
    if (last) last.querySelector("[data-f=name]").focus();
  }

  function removeRecipient(idx) {
    readRecipientsFromDom();
    V.recipients.splice(idx, 1);
    renderRecipients();
  }

  function fillSettingsForm() {
    const cfg = V.config || {};
    const sch = cfg.schedule || { enabled: true, hourIst: 20, minuteIst: 0 };
    if ($("vr-sched-enabled")) $("vr-sched-enabled").checked = sch.enabled !== false;
    if ($("vr-sched-time")) $("vr-sched-time").value = `${String(sch.hourIst ?? 20).padStart(2, "0")}:${String(sch.minuteIst ?? 0).padStart(2, "0")}`;
    if ($("vr-min-side")) $("vr-min-side").value = String(cfg.minSideAudits || 1);
    if ($("vr-excl-errors")) $("vr-excl-errors").checked = cfg.excludeTranscriptErrors !== false;
    if ($("vr-incl-zero")) $("vr-incl-zero").checked = Boolean(cfg.includeZeroAuditSegments);
  }

  function readSettingsPayload() {
    const recipients = readRecipientsFromDom();
    const timeVal = ($("vr-sched-time") && $("vr-sched-time").value) || "20:00";
    const [hh, mm] = timeVal.split(":").map(Number);
    return {
      recipients,
      schedule: {
        enabled: $("vr-sched-enabled") ? $("vr-sched-enabled").checked : true,
        hourIst: Number.isFinite(hh) ? hh : 20,
        minuteIst: Number.isFinite(mm) ? mm : 0
      },
      minSideAudits: Number(($("vr-min-side") && $("vr-min-side").value) || 1),
      excludeTranscriptErrors: $("vr-excl-errors") ? $("vr-excl-errors").checked : true,
      includeZeroAuditSegments: $("vr-incl-zero") ? $("vr-incl-zero").checked : false
    };
  }

  function populateDateSelect() {
    const sel = $("vr-date");
    if (!sel) return;
    const opts = [];
    const seen = new Set();
    if (V.todayIst) {
      const todayEntry = V.dates.find(d => d.date === V.todayIst);
      opts.push(`<option value="${esc(V.todayIst)}">${esc(V.todayIst)} (Today IST · ${todayEntry ? `${fmt(todayEntry.calls)} audits` : "0 audits yet"})</option>`);
      seen.add(V.todayIst);
    }
    for (const d of V.dates) {
      if (seen.has(d.date)) continue;
      seen.add(d.date);
      opts.push(`<option value="${esc(d.date)}">${esc(d.date)} (${fmt(d.calls)} audits · ${d.segments} segments)</option>`);
    }
    sel.innerHTML = opts.join("");
    const todayHasAudits = V.dates.some(d => d.date === V.todayIst && d.calls > 0);
    if (!todayHasAudits && V.dates.length) sel.value = V.dates[0].date;
  }

  function renderLog() {
    const el = $("vr-log-list");
    if (!el) return;
    if (!V.log.length) {
      el.innerHTML = `<p class="text-xs text-slate-500">No vertical accuracy reports sent yet.</p>`;
      return;
    }
    el.innerHTML = `
      <div class="overflow-x-auto border border-[#EAECF0] rounded-xl">
        <table class="w-full text-left text-xs">
          <thead class="bg-slate-50 text-slate-600 border-b border-[#EAECF0]">
            <tr>
              <th class="px-2.5 py-1.5 font-semibold">Time (IST)</th>
              <th class="px-2.5 py-1.5 font-semibold">Mode</th>
              <th class="px-2.5 py-1.5 font-semibold">Audit Day</th>
              <th class="px-2.5 py-1.5 font-semibold text-right">Audits</th>
              <th class="px-2.5 py-1.5 font-semibold">Recipients</th>
              <th class="px-2.5 py-1.5 font-semibold">Status</th>
            </tr>
          </thead>
          <tbody class="divide-y divide-slate-100">
            ${V.log.map(l => {
              const dt = l.at ? new Date(l.at).toLocaleString("en-IN", { timeZone: "Asia/Kolkata", day: "2-digit", month: "short", hour: "2-digit", minute: "2-digit", hour12: true }) : "-";
              const rec = [l.to ? `To: ${l.to}` : "", l.cc ? `CC: ${l.cc}` : "", l.bccCount ? `BCC: ${l.bccCount}` : ""].filter(Boolean).join(" · ");
              return `
                <tr class="bg-white">
                  <td class="px-2.5 py-1.5 whitespace-nowrap text-slate-600">${esc(dt)}</td>
                  <td class="px-2.5 py-1.5 whitespace-nowrap">${l.mode === "scheduled" ? `<span class="px-1.5 py-0.5 rounded bg-indigo-50 text-indigo-700 text-[11px] font-bold">8 PM Auto</span>` : `<span class="px-1.5 py-0.5 rounded bg-slate-100 text-slate-700 text-[11px] font-semibold">Manual</span>`}</td>
                  <td class="px-2.5 py-1.5 font-mono text-slate-700 whitespace-nowrap">${esc(l.date)}</td>
                  <td class="px-2.5 py-1.5 text-right tabular-nums">${fmt(l.totalCalls)}</td>
                  <td class="px-2.5 py-1.5 text-slate-600 break-all">${esc(rec || "-")}</td>
                  <td class="px-2.5 py-1.5">${l.status === "sent" ? `<span class="text-emerald-700 font-bold">Sent</span>` : l.status === "waiting" ? `<span class="text-amber-700 font-bold" title="${esc(l.error || "")}">Waiting</span>` : `<span class="text-rose-700 font-bold" title="${esc(l.error || "")}">Failed</span>`}</td>
                </tr>`;
            }).join("")}
          </tbody>
        </table>
      </div>`;
  }

  function renderPreviewBox() {
    const box = $("vr-preview-box");
    if (!box) return;
    const p = V.preview;
    if (!p || !p.report) {
      box.innerHTML = `<p class="text-xs text-slate-500">Select a date and click Preview to inspect the report.</p>`;
      return;
    }
    const r = p.report;
    const rec = readRecipientsFromDom();
    const toList = rec.filter(x => x.type === "to").map(x => x.email).join(", ");
    const ccList = rec.filter(x => x.type === "cc").map(x => x.email).join(", ");
    const bccList = rec.filter(x => x.type === "bcc").map(x => x.email).join(", ");

    const sideTable = (title, rows, key, headerCount, fn, warnAt, badAt) => `
      <div class="min-w-0">
        <div class="text-xs font-bold text-slate-800 mb-1.5">${esc(title)}</div>
        ${rows.length ? `
          <div class="overflow-x-auto border border-[#EAECF0] rounded-lg">
            <table class="w-full text-left text-xs">
              <thead class="bg-slate-50 text-slate-600 border-b border-[#EAECF0]">
                <tr>
                  <th class="px-2.5 py-1.5 font-semibold">Parameter</th>
                  <th class="px-2 py-1.5 font-semibold text-right">${key === "recall" ? "Recall" : "Spec"}</th>
                  <th class="px-2 py-1.5 font-semibold text-right">${esc(headerCount)}</th>
                </tr>
              </thead>
              <tbody class="divide-y divide-slate-100">
                ${rows.map(item => {
                  const v = item[key];
                  const tone = v === null ? "text-slate-400" : v < badAt ? "text-rose-700 font-bold" : v < warnAt ? "text-amber-700 font-bold" : "text-emerald-700 font-bold";
                  return `
                    <tr class="bg-white">
                      <td class="px-2.5 py-1.5 font-semibold text-slate-900">${esc(item.name)}</td>
                      <td class="px-2 py-1.5 text-right tabular-nums whitespace-nowrap ${tone}">${fmtR(v)}</td>
                      <td class="px-2 py-1.5 text-right font-mono text-[10.5px] text-slate-500 whitespace-nowrap">${esc(fn(item))}</td>
                    </tr>`;
                }).join("")}
              </tbody>
            </table>
          </div>
        ` : `<div class="px-3 py-2 rounded-lg bg-emerald-50 border border-emerald-200 text-xs text-emerald-800">No ${key === "recall" ? "Recall" : "Specificity"} failures (100%)</div>`}
      </div>`;

    box.innerHTML = `
      <div class="bg-white border border-[#EAECF0] rounded-xl p-3.5 space-y-2 text-xs">
        <div class="text-xs text-slate-600 border-b border-slate-100 pb-2 space-y-0.5">
          <div><strong>Subject:</strong> <span class="text-slate-900">${esc(p.subject)}</span></div>
          <div><strong>To:</strong> ${esc(toList || "(none)")}${ccList ? ` · <strong>CC:</strong> ${esc(ccList)}` : ""}${bccList ? ` · <strong>BCC:</strong> ${esc(bccList)}` : ""}</div>
        </div>
        <div class="flex flex-wrap gap-3 text-xs text-slate-700 pt-0.5">
          <span><strong>${fmt(r.totalCalls)}</strong> daily audits</span>
          <span><strong>${r.segmentsWithAudits}</strong> segment(s) audited</span>
          <span>Overall Recall: <strong>${fmtR(r.overallRecall)}</strong></span>
          <span>Overall Specificity: <strong>${fmtR(r.overallSpecificity)}</strong></span>
          <span>Segments with failures: <strong>${r.segmentsWithFailures}</strong></span>
        </div>
      </div>
      ${(r.dataWarnings || []).length ? `<div class="bg-amber-50 border border-amber-300 rounded-xl px-3.5 py-2.5 text-xs text-amber-900"><strong>Data warning:</strong> these sheets could not be read, so their segments may be missing audits: ${r.dataWarnings.map(w => `${esc(w.sheet)} (${esc(w.error)})`).join("; ")}.</div>` : ""}
      ${r.segments.length ? r.segments.map(seg => `
        <div class="border border-[#EAECF0] rounded-xl overflow-hidden bg-white">
          <div class="px-3.5 py-2 bg-[#0F172A] text-white text-xs font-bold flex flex-wrap items-center justify-between gap-2">
            <span>${esc(seg.name)}</span>
            <span class="font-normal text-xs text-slate-300">${fmt(seg.dailyCalls)} daily audits · Recall ${fmtR(seg.overallRecall)} · Specificity ${fmtR(seg.overallSpecificity)}</span>
          </div>
          ${seg.dailyCalls === 0
            ? `<p class="px-3.5 py-2.5 text-xs ${seg.stale ? "text-amber-800 font-medium" : "text-slate-500"}">${seg.stale ? "Not updated: this segment's sheet could not be read, so audits for this day may be missing." : `No audits recorded for this segment on ${esc(r.prettyDate)}.`}</p>`
            : `<div class="p-3 grid grid-cols-1 md:grid-cols-2 gap-3">
                 ${sideTable("Top 5 Low Recall", seg.lowRecall, "recall", "TP / FF", x => `${x.tp} / ${x.ff}`, 90, 75)}
                 ${sideTable("Top 5 Low Specificity", seg.lowSpecificity, "specificity", "TF / FP", x => `${x.tf} / ${x.fp}`, 80, 65)}
               </div>`}
        </div>`).join("") : `<div class="p-4 rounded-xl bg-slate-50 border border-[#EAECF0] text-xs text-slate-600 text-center">No audits recorded on ${esc(r.prettyDate)}. Pick another date above to inspect historical days.</div>`}`;
  }

  async function refreshPreview() {
    const payload = readSettingsPayload();
    const date = ($("vr-date") && $("vr-date").value) || V.todayIst;
    const box = $("vr-preview-box");
    if (box) box.innerHTML = `<p class="text-xs text-slate-500 py-4 text-center">Computing side-by-side tables across all segments...</p>`;
    const res = await apiWrite("/api/vertical-report/preview", {
      body: JSON.stringify({
        date,
        minSideAudits: payload.minSideAudits,
        excludeTranscriptErrors: payload.excludeTranscriptErrors,
        includeZeroAuditSegments: payload.includeZeroAuditSegments
      })
    });
    const body = await res.json().catch(() => ({}));
    if (!res.ok) {
      if (box) box.innerHTML = `<p class="text-xs text-rose-600">${esc(body.error || "Could not preview report")}</p>`;
      return;
    }
    V.preview = body;
    V.mail = body.mail;
    renderMailAndScheduleBanner();
    renderPreviewBox();
  }

  async function saveSettings() {
    let payload;
    try {
      payload = readSettingsPayload();
    } catch (e) {
      return setMsg(e.message, "error");
    }
    const res = await apiWrite("/api/vertical-report/config", { body: JSON.stringify(payload) });
    const body = await res.json().catch(() => ({}));
    if (!res.ok) return setMsg(body.error || "Could not save settings", "error");
    V.config = body.config;
    V.recipients = (V.config.recipients || []).map(r => ({ ...r }));
    V.persistent = Boolean(body.persistent);
    renderRecipients();
    renderMailAndScheduleBanner();
    setMsg(V.persistent ? "Saved recipients & 8 PM schedule permanently (shared across all devices)." : "Saved recipients & schedule for this session.", "ok");
    await refreshPreview();
  }

  async function sendNow(btn) {
    const payload = readSettingsPayload();
    if (!payload.recipients.length) {
      return setMsg("Add at least one recipient (To, CC, or BCC) first.", "error");
    }
    if (V.mail && !V.mail.ready) {
      return setMsg("Connect Gmail in Daily Fail Review before sending.", "error");
    }
    if (btn && btn.dataset.armed !== "1") {
      btn.dataset.armed = "1";
      btn.classList.remove("bg-emerald-600", "hover:bg-emerald-700");
      btn.classList.add("bg-rose-600", "hover:bg-rose-700");
      btn.querySelector("span").innerText = `Confirm: send to ${payload.recipients.length} recipient(s)`;
      setMsg("Click the red button again to send this single consolidated report.", "warn");
      setTimeout(() => {
        if (btn.isConnected && btn.dataset.armed === "1") {
          btn.dataset.armed = "";
          btn.classList.remove("bg-rose-600", "hover:bg-rose-700");
          btn.classList.add("bg-emerald-600", "hover:bg-emerald-700");
          btn.querySelector("span").innerText = "Send report now";
        }
      }, 15000);
      return;
    }
    if (btn) {
      btn.dataset.armed = "";
      btn.disabled = true;
      btn.querySelector("span").innerText = "Sending...";
    }
    try {
      // Save recipients & schedule automatically when sending, or send with current recipients
      const date = ($("vr-date") && $("vr-date").value) || V.todayIst;
      const res = await apiWrite("/api/vertical-report/send", {
        body: JSON.stringify({
          date,
          recipients: payload.recipients,
          minSideAudits: payload.minSideAudits,
          excludeTranscriptErrors: payload.excludeTranscriptErrors,
          includeZeroAuditSegments: payload.includeZeroAuditSegments
        })
      });
      const body = await res.json().catch(() => ({}));
      if (!res.ok) return setMsg(body.error || `Send failed (HTTP ${res.status})`, "error");
      setMsg(`Report sent for ${body.date} (${fmt(body.totalCalls)} audits, ${body.segmentsWithFailures} segment(s) with failures).`, "ok");
      if (window.showToast) showToast("Vertical Accuracy report sent!");
      const logRes = await api("/api/vertical-report/log");
      if (logRes.ok) {
        const logData = await logRes.json().catch(() => ({}));
        V.log = logData.log || [];
        renderLog();
      }
    } finally {
      if (btn) {
        btn.disabled = false;
        btn.classList.remove("bg-rose-600", "hover:bg-rose-700");
        btn.classList.add("bg-emerald-600", "hover:bg-emerald-700");
        btn.querySelector("span").innerText = "Send report now";
      }
    }
  }

  async function open() {
    setMsg("", "info");
    $("vertical-report-modal").classList.remove("hidden");
    const res = await api("/api/vertical-report/config");
    if (!res.ok) {
      setMsg(`Could not load report settings (HTTP ${res.status}).`, "error");
      return;
    }
    const data = await res.json();
    V.config = data.config;
    V.recipients = (V.config.recipients || []).map(r => ({ ...r }));
    V.dates = data.dates || [];
    V.todayIst = data.todayIst || "";
    V.mail = data.mail;
    V.persistent = Boolean(data.persistent);
    V.alreadySentToday = Boolean(data.alreadySentToday);
    V.log = data.log || [];

    renderMailAndScheduleBanner();
    renderRecipients();
    fillSettingsForm();
    populateDateSelect();
    renderLog();
    await refreshPreview();
    if (window.lucide) window.lucide.createIcons();
  }

  function close() {
    $("vertical-report-modal").classList.add("hidden");
  }

  window.VerticalReport = {
    open,
    close,
    addRecipient,
    removeRecipient,
    saveSettings,
    refreshPreview,
    sendNow
  };
})();
