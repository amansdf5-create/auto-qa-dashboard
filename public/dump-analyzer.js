// Parameter Summary tab: upload a dump and see Pass / Fail / NA / Null per parameter.
// Talks to /api/dump/* (see server/dump/routes.js). Uses esc(), showToast() and showLogin()
// from app.js. All values from the file are escaped before they are put on the page.
(function () {
  const S = {
    id: null,
    upload: null,      // upload response (file, meta, layout, sources, facets, timings)
    summary: null,     // current summary
    sort: { key: "failPct", dir: -1 },
    level: "calls",    // "calls" (one rolled-up verdict per call) or "checks" (summed sub-parameter checks)
    search: "",
    showEmpty: false,  // show parameters with no data under the current filter
    busy: false
  };

  const $ = id => document.getElementById(id);
  const fmt = n => (n === null || n === undefined ? "-" : Number(n).toLocaleString("en-IN"));
  const pc = v => (v === null || v === undefined ? "-" : `${Number(v).toFixed(1)}%`);
  const ms = v => (v === null || v === undefined ? "-" : v < 1000 ? `${Math.round(v)} ms` : `${(v / 1000).toFixed(2)} s`);
  const LAYOUTS = { export: "Auto QA export (score / P / F / NA per parameter)", audit: "Audit sheet (Auto QA vs Manual QA)", wide: "One row per call", long: "One row per call and parameter", json: "Auto QA JSON output", "wide+json": "One row per call with JSON output" };

  // ---------------------------------------------------------------------------
  // Upload
  // ---------------------------------------------------------------------------
  function pickFile() { $("dump-file-input").click(); }

  function onFileChosen(file) {
    if (!file) return;
    const max = 20 * 1024 * 1024;
    if (file.size > max) return setStatus(`This file is ${(file.size / 1048576).toFixed(1)} MB; the limit is 20 MB. Export only the columns you need, or save as CSV.`, "error");
    if (!/\.(csv|tsv|txt|xlsx|xls)$/i.test(file.name)) return setStatus("Upload a .csv, .tsv, .xlsx or .xls file.", "error");
    upload(file);
  }

  function upload(file) {
    if (S.busy) return;
    S.busy = true;
    const sep = $("dump-sub-sep").value.trim();
    const qs = new URLSearchParams({ name: file.name });
    if (sep) qs.set("sep", sep);
    const t0 = performance.now();
    setStatus(`Uploading ${file.name}...`, "info");
    setProgress(0);
    const xhr = new XMLHttpRequest();
    xhr.open("POST", `/api/dump/upload?${qs}`);
    xhr.withCredentials = true;
    xhr.setRequestHeader("Content-Type", "application/octet-stream");
    xhr.upload.onprogress = e => { if (e.lengthComputable) setProgress(Math.round((e.loaded / e.total) * 100)); };
    xhr.upload.onload = () => setStatus("Analysing...", "info");
    xhr.onerror = () => { S.busy = false; setProgress(null); setStatus("Upload failed: could not reach the server.", "error"); };
    xhr.onload = () => {
      S.busy = false;
      setProgress(null);
      let body = {};
      try { body = JSON.parse(xhr.responseText || "{}"); } catch (e) { /* not json */ }
      if (xhr.status === 401) { if (window.showLogin) showLogin("Your session has ended. Please log in again."); return; }
      if (xhr.status !== 200) return setStatus(body.error || `Upload failed (HTTP ${xhr.status})`, "error");
      S.id = body.id;
      S.upload = body;
      S.upload.clientTotalMs = performance.now() - t0;
      S.summary = body.summary;
      resetFilters();
      setStatus("", "info");
      render();
      window.__dumpTimings = { uploadAndAnalyseMs: S.upload.clientTotalMs, server: body.timings };
    };
    xhr.send(file);
  }

  // ---------------------------------------------------------------------------
  // Filters
  // ---------------------------------------------------------------------------
  function resetFilters() {
    const u = S.upload;
    const src = $("dump-source");
    src.innerHTML = u.sources.map(s => `<option value="${esc(s)}">${s === "auto" ? "Auto QA" : s === "manual" ? "Manual QA" : "Dump"}</option>`).join("");
    $("dump-source-wrap").classList.toggle("hidden", u.sources.length < 2);
    const range = u.meta.dateRange;
    $("dump-from").value = ""; $("dump-to").value = "";
    $("dump-from").min = $("dump-to").min = range ? range.from : "";
    $("dump-from").max = $("dump-to").max = range ? range.to : "";
    $("dump-date-wrap").classList.toggle("hidden", !range);
    fillSelect("dump-agent", u.facets.agents, "All agents");
    fillSelect("dump-template", u.facets.templates, "All segments", segDisplay);
    $("dump-groupby").value = "";
    S.level = "calls";
    $("dump-level").value = "calls";
    $("dump-level-wrap").classList.toggle("hidden", !(u.summary.totals && u.summary.totals.checks));
    for (const opt of $("dump-groupby").options) {
      const need = { day: !!range, week: !!range, month: !!range, agent: u.facets.agents.length > 0, auditor: u.facets.auditors.length > 0, template: u.facets.templates.length > 0 };
      if (opt.value) opt.disabled = !need[opt.value];
    }
  }

  function segDisplay(code) {
    const c = String(code || "").toUpperCase();
    let m = c.match(/^O(\d+)\+?_?(MALE|FEMALE)/);
    if (m) return `O${m[1]} ${m[2] === "MALE" ? "Male" : "Female"} (${code})`;
    m = c.match(/^PC_?(MALE|FEMALE)/);
    if (m) return `PC ${m[1] === "MALE" ? "Male" : "Female"} (${code})`;
    m = c.match(/^PRE_?SALES_?(MALE|FEMALE)/);
    if (m) return `Presales ${m[1] === "MALE" ? "Male" : "Female"} (${code})`;
    return String(code || "");
  }

  function fillSelect(id, values, allLabel, formatLabel) {
    const el = $(id);
    const fmtFn = formatLabel || (v => v);
    el.innerHTML = `<option value="">${allLabel}</option>` + values.map(v => `<option value="${esc(v)}">${esc(fmtFn(v))}</option>`).join("");
    el.parentElement.classList.toggle("hidden", values.length === 0);
  }

  function queryString() {
    const q = new URLSearchParams();
    const add = (k, id) => { const v = $(id).value; if (v) q.set(k, v); };
    add("source", "dump-source"); add("from", "dump-from"); add("to", "dump-to");
    add("agent", "dump-agent"); add("template", "dump-template"); add("groupBy", "dump-groupby");
    return q.toString();
  }

  let refreshTimer = null;
  function onFilterChange() {
    clearTimeout(refreshTimer);
    refreshTimer = setTimeout(refresh, 120);
  }

  async function refresh() {
    if (!S.id) return;
    const t0 = performance.now();
    const res = await api(`/api/dump/${encodeURIComponent(S.id)}/summary?${queryString()}`);
    if (res.status === 404) { setStatus("This analysis has expired. Upload the file again.", "error"); return clear(true); }
    if (!res.ok) return;
    S.summary = await res.json();
    S.summary.clientMs = performance.now() - t0;
    render();
  }

  // ---------------------------------------------------------------------------
  // Rendering
  // ---------------------------------------------------------------------------
  function setStatus(text, kind) {
    const cls = `text-[11px] mt-2 min-h-[16px] ${kind === "error" ? "text-rose-600" : "text-slate-500"}`;
    const el = $("dump-status");
    if (el) { el.className = cls; el.innerText = text || ""; }
    const rel = $("review-upload-status");
    if (rel) {
      rel.className = `text-[11px] ${kind === "error" ? "text-rose-600" : "text-slate-500"} ${text ? "" : "hidden"}`;
      rel.innerText = text || "";
    }
  }
  function setProgress(p) {
    const bar = $("dump-progress");
    bar.parentElement.classList.toggle("hidden", p === null);
    if (p !== null) bar.style.width = `${p}%`;
  }

  function render() {
    const u = S.upload, s = S.summary;
    $("dump-results").classList.toggle("hidden", !u);
    $("dump-empty").classList.toggle("hidden", !!u);
    $("dump-export-btn").disabled = !u;
    $("dump-clear-btn").disabled = !u;
    if (window.ReviewMailer) window.ReviewMailer.onAnalysis(u ? S.id : null, u);
    if (!u || !s) return;

    // File and detection strip
    const m = u.meta;
    const chips = [
      ["File", `${u.file.name}${u.file.sheet ? ` (tab: ${u.file.sheet})` : ""}`],
      ["Layout", LAYOUTS[u.layout] || u.layout],
      ["Calls", fmt(m.calls)],
      ["Parameters", fmt(m.parameters)],
      u.layout === "export" && u.summary.totals.checks
        ? ["Sub-parameter checks", fmt(u.summary.totals.checks.total)]
        : ["Sub-parameters rolled up", fmt(m.subRollups)],
      ["Dates", m.dateRange ? `${m.dateRange.from} to ${m.dateRange.to}` : "No date column"],
      ["Processed", `${ms(u.clientTotalMs)} (server ${ms(u.timings.parseMs + u.timings.analyzeMs + u.timings.summarizeMs)})`]
    ];
    $("dump-meta").innerHTML = chips.map(([k, v]) => `<div class="px-2.5 py-1.5 rounded-lg bg-slate-50 border border-[#EAECF0] min-w-0"><div class="text-[10px] font-semibold text-slate-500">${esc(k)}</div><div class="text-[11px] font-bold text-slate-900 break-words">${esc(v)}</div></div>`).join("");
    const notes = [...(m.warnings || [])];
    if (m.undatedCalls && m.dateRange) notes.push(`${fmt(m.undatedCalls)} call(s) have no readable date and are left out when a date filter is set.`);
    if (m.unmappedValues && m.unmappedValues.length) notes.push(`Text that is not Pass, Fail or NA is counted as Null: ${m.unmappedValues.slice(0, 6).map(x => `"${x.value}" (${fmt(x.count)})`).join(", ")}.`);
    if (u.layout === "audit") notes.push("Counts are per unique call: when a call has several rows, its verdicts are rolled up into one.");
    $("dump-notes").innerHTML = notes.map(n => `<li>${esc(n)}</li>`).join("");
    $("dump-notes").classList.toggle("hidden", notes.length === 0);

    // KPI cards
    const checks = S.level === "checks" && s.totals.checks;
    const t = checks ? s.totals.checks : s.totals;
    const unit = checks ? "checks" : "verdicts";
    const kpis = [
      ["Calls in view", fmt(s.calls), checks ? `${fmt(t.total)} sub-parameter checks` : ""],
      ["Pass %", pc(t.passPct), `${fmt(t.pass)} ${unit}`],
      ["Fail %", pc(t.failPct), `${fmt(t.fail)} ${unit}`],
      ["NA %", pc(t.naPct), `${fmt(t.na)} ${unit}`],
      checks ? ["Pass rate excluding NA", pc(t.passRateExNa), "Pass ÷ (Pass + Fail)"] : ["Null", fmt(t.null), `${pc(t.nullPct)} of all cells`],
      checks ? null : ["Pass rate excluding NA", pc(t.passRateExNa), "Pass ÷ (Pass + Fail)"]
    ].filter(Boolean);
    if (s.callLevel) {
      if (s.callLevel.avgQaScore !== null) kpis.push(["Average QA score", fmt(s.callLevel.avgQaScore), "qa_score column"]);
      if (s.callLevel.criticalFailPct !== null) kpis.push(["Critical fail %", pc(s.callLevel.criticalFailPct), `${fmt(s.callLevel.criticalFails)} calls`]);
    }
    $("dump-kpis").className = `grid grid-cols-2 md:grid-cols-4 ${kpis.length > 6 ? "xl:grid-cols-8" : "xl:grid-cols-6"} gap-3`;
    $("dump-kpis").innerHTML = kpis.map(([k, v, sub]) => `
      <div class="bg-white p-3.5 rounded-xl border border-[#EAECF0]">
        <div class="text-[10px] font-bold text-slate-500 uppercase tracking-wider">${esc(k)}</div>
        <div class="text-lg font-bold text-slate-900 tabular-nums mt-0.5">${esc(v)}</div>
        <div class="text-[10px] text-slate-500 mt-0.5">${esc(sub)}</div>
      </div>`).join("");

    renderParamTable();
    renderGroups();
    $("dump-timing").innerText = s.clientMs !== undefined ? `Updated in ${ms(s.clientMs)} (server ${ms(s.summarizeMs)})` : "";
  }

  const COLS = [
    ["name", "Parameter", "left"], ["subParameters", "Sub-params", "right"], ["pass", "Pass", "right"], ["fail", "Fail", "right"],
    ["na", "NA", "right"], ["null", "Null", "right"], ["passPct", "Pass %", "right"], ["failPct", "Fail %", "right"],
    ["naPct", "NA %", "right"], ["passRateExNa", "Pass rate excl. NA", "right"]
  ];

  // In "checks" mode the table reads each parameter's summed sub-parameter checks
  function rowView(p) {
    if (S.level !== "checks" || !p.checks) return p;
    const c = p.checks;
    return { name: p.name, subParameters: p.subParameters, pass: c.pass, fail: c.fail, na: c.na, null: null, passPct: c.passPct, failPct: c.failPct, naPct: c.naPct, passRateExNa: c.passRateExNa, evaluated: c.total, avgScore: p.avgScore };
  }

  function activeCols() {
    let cols = COLS.filter(([k]) => !(k === "subParameters" && S.upload && S.upload.layout === "export"));
    if (S.level === "checks") cols = cols.filter(([k]) => k !== "null");
    if (S.summary && S.summary.parameters.some(p => p.avgScore !== undefined)) cols = [...cols, ["avgScore", "Avg score", "right"]];
    return cols;
  }

  function renderParamTable() {
    const head = $("dump-param-head");
    const COLS_NOW = activeCols();
    head.innerHTML = COLS_NOW.map(([k, label, align]) => {
      const active = S.sort.key === k;
      return `<th class="py-2.5 px-2.5 text-${align} whitespace-nowrap cursor-pointer select-none hover:text-slate-900" onclick="DumpAnalyzer.sortBy('${k}')">${esc(label)}${active ? (S.sort.dir < 0 ? " ↓" : " ↑") : ""}</th>`;
    }).join("") + `<th class="py-2.5 px-2.5 text-left min-w-[140px]">Split</th>`;

    const q = S.search.toLowerCase();
    // A parameter with no Pass, Fail, NA or Null under the current filter does not belong to the
    // selected segment(s): hide it unless the user asks to see all.
    const hasData = p => (p.pass || 0) + (p.fail || 0) + (p.na || 0) + (p.null || 0) > 0;
    const all = S.summary.parameters.map(rowView);
    const withData = all.filter(hasData);
    const hiddenEmpty = all.length - withData.length;
    const rows = (S.showEmpty ? all : withData)
      .filter(p => !q || p.name.toLowerCase().includes(q))
      .sort((a, b) => {
        const k = S.sort.key, x = a[k], y = b[k];
        if (typeof x === "string") return S.sort.dir * x.localeCompare(y);
        return S.sort.dir * ((x === null ? -1 : x) - (y === null ? -1 : y));
      });
    const countEl = $("dump-param-count");
    const shown = q ? `${rows.length} matching, ` : "";
    countEl.innerHTML = `${shown}${withData.length} parameter${withData.length === 1 ? "" : "s"} with data for this filter` +
      (hiddenEmpty ? ` · ${hiddenEmpty} with no data ${S.showEmpty ? "shown" : "hidden"} <button type="button" onclick="DumpAnalyzer.toggleEmpty()" class="ml-1 underline text-slate-700 hover:text-slate-900">${S.showEmpty ? "Hide them" : "Show all"}</button>` : "");
    const cell = (p, k) => {
      const v = p[k];
      if (k === "name") return `<td class="py-2 px-2.5 font-semibold text-slate-900 text-xs">${esc(v)}</td>`;
      if (k === "subParameters") return `<td class="py-2 px-2.5 text-right text-slate-500 text-[11px] tabular-nums">${v || "-"}</td>`;
      if (k === "passPct") return `<td class="py-2 px-2.5 text-right text-[11px] tabular-nums font-semibold text-emerald-700">${pc(v)}</td>`;
      if (k === "failPct") {
        const tone = v === null ? "text-slate-400" : v >= 30 ? "text-rose-700" : v >= 15 ? "text-amber-700" : "text-slate-700";
        return `<td class="py-2 px-2.5 text-right text-[11px] tabular-nums font-semibold ${tone}">${pc(v)}</td>`;
      }
      if (k === "naPct") return `<td class="py-2 px-2.5 text-right text-[11px] tabular-nums text-slate-600">${pc(v)}</td>`;
      if (k === "passRateExNa") return `<td class="py-2 px-2.5 text-right text-[11px] tabular-nums font-semibold text-slate-900">${pc(v)}</td>`;
      if (k === "avgScore") return `<td class="py-2 px-2.5 text-right text-[11px] tabular-nums text-slate-700">${v === null || v === undefined ? "-" : Number(v).toFixed(2)}</td>`;
      return `<td class="py-2 px-2.5 text-right text-[11px] tabular-nums ${k === "null" ? "text-slate-500" : ""}">${fmt(v)}</td>`;
    };
    $("dump-param-body").innerHTML = rows.map(p => {
      const total = p.evaluated + (p.null || 0) || 1;
      const w = v => `${((v / total) * 100).toFixed(2)}%`;
      return `
      <tr class="border-b border-slate-100 hover:bg-slate-50/60">
        ${COLS_NOW.map(([k]) => cell(p, k)).join("")}
        <td class="py-2 px-2.5">
          <div class="flex h-2 w-full rounded-full overflow-hidden bg-slate-100" title="Pass ${fmt(p.pass)} | Fail ${fmt(p.fail)} | NA ${fmt(p.na)} | Null ${fmt(p.null)}">
            <div class="bg-emerald-500" style="width:${w(p.pass)}"></div><div class="bg-rose-500" style="width:${w(p.fail)}"></div>
            <div class="bg-slate-400" style="width:${w(p.na)}"></div><div class="bg-slate-200" style="width:${w(p.null || 0)}"></div>
          </div>
        </td>
      </tr>`;
    }).join("") || `<tr><td colspan="${COLS_NOW.length + 1}" class="py-6 text-center text-xs text-slate-500">No parameters match</td></tr>`;
  }

  function renderGroups() {
    const s = S.summary;
    const wrap = $("dump-groups");
    wrap.classList.toggle("hidden", !s.groups);
    if (!s.groups) return;
    const labels = { day: "Day", week: "Week", month: "Month", agent: "Agent", auditor: "Auditor", template: "Segment / Template" };
    // Show the 12 parameters with the most fails as columns
    const top = s.parameters.map((p, i) => ({ i, name: p.name, fail: p.fail })).sort((a, b) => b.fail - a.fail).slice(0, 12);
    $("dump-groups-title").innerText = `By ${labels[s.filters.groupBy] || "group"}: fail % for the ${top.length} parameters with the most fails`;
    $("dump-groups-head").innerHTML = `<th class="py-2.5 px-2.5 text-left sticky left-0 bg-slate-50">${esc(labels[s.filters.groupBy] || "Group")}</th><th class="py-2.5 px-2 text-right">Calls</th><th class="py-2.5 px-2 text-right">Pass %</th><th class="py-2.5 px-2 text-right">Fail %</th><th class="py-2.5 px-2 text-right">NA %</th>` +
      (s.callLevel && s.callLevel.avgQaScore !== null ? `<th class="py-2.5 px-2 text-right">Avg QA score</th>` : "") +
      (s.callLevel && s.callLevel.criticalFailPct !== null ? `<th class="py-2.5 px-2 text-right">Critical fail %</th>` : "") +
      top.map(t => `<th class="py-2.5 px-2 text-right max-w-[120px] truncate" title="${esc(t.name)}">${esc(t.name.length > 18 ? t.name.slice(0, 17) + "…" : t.name)}</th>`).join("");
    $("dump-groups-body").innerHTML = s.groups.map(g => `
      <tr class="border-b border-slate-100">
        <td class="py-2 px-2.5 font-semibold text-slate-900 text-xs sticky left-0 bg-white whitespace-nowrap">${esc(g.key)}</td>
        <td class="py-2 px-2 text-right text-[11px] tabular-nums">${fmt(g.calls)}</td>
        <td class="py-2 px-2 text-right text-[11px] tabular-nums text-emerald-700 font-semibold">${pc(g.totals.passPct)}</td>
        <td class="py-2 px-2 text-right text-[11px] tabular-nums text-rose-700 font-semibold">${pc(g.totals.failPct)}</td>
        <td class="py-2 px-2 text-right text-[11px] tabular-nums">${pc(g.totals.naPct)}</td>
        ${s.callLevel && s.callLevel.avgQaScore !== null ? `<td class="py-2 px-2 text-right text-[11px] tabular-nums">${fmt(g.avgQaScore)}</td>` : ""}
        ${s.callLevel && s.callLevel.criticalFailPct !== null ? `<td class="py-2 px-2 text-right text-[11px] tabular-nums">${pc(g.criticalFailPct)}</td>` : ""}
        ${top.map(t => {
          const [p, f, n] = g.byParameter[t.i];
          const ev = p + f + n;
          const v = ev ? (f / ev) * 100 : null;
          const bg = v === null ? "" : v >= 30 ? "bg-rose-50 text-rose-700" : v >= 15 ? "bg-amber-50 text-amber-800" : "text-slate-700";
          return `<td class="py-2 px-2 text-right text-[11px] tabular-nums ${bg}" title="${esc(t.name)}: Pass ${p}, Fail ${f}, NA ${n}">${v === null ? "-" : v.toFixed(1) + "%"}</td>`;
        }).join("")}
      </tr>`).join("");
  }

  // ---------------------------------------------------------------------------
  // Actions
  // ---------------------------------------------------------------------------
  function toggleEmpty() {
    S.showEmpty = !S.showEmpty;
    renderParamTable();
  }

  function sortBy(key) {
    S.sort = S.sort.key === key ? { key, dir: -S.sort.dir } : { key, dir: key === "name" ? 1 : -1 };
    renderParamTable();
  }

  function exportCsv() {
    if (!S.id) return;
    // Same-origin GET with the session cookie; the browser downloads the file
    window.location.href = `/api/dump/${encodeURIComponent(S.id)}/export.csv?${queryString()}`;
  }

  async function clear(silent) {
    if (S.id && !silent) { try { await api(`/api/dump/${encodeURIComponent(S.id)}`, { method: "DELETE" }); } catch (e) { /* already gone */ } }
    S.id = null; S.upload = null; S.summary = null;
    $("dump-file-input").value = "";
    render();
  }

  function onShow() {
    if (window.lucide) window.lucide.createIcons();
  }

  function init() {
    const zone = $("dump-dropzone");
    if (!zone) return;
    $("dump-file-input").addEventListener("change", e => onFileChosen(e.target.files[0]));
    ["dragenter", "dragover"].forEach(ev => zone.addEventListener(ev, e => { e.preventDefault(); zone.classList.add("border-[#0F172A]", "bg-slate-50"); }));
    ["dragleave", "drop"].forEach(ev => zone.addEventListener(ev, e => { e.preventDefault(); zone.classList.remove("border-[#0F172A]", "bg-slate-50"); }));
    zone.addEventListener("drop", e => onFileChosen(e.dataTransfer.files[0]));
    ["dump-source", "dump-from", "dump-to", "dump-agent", "dump-template", "dump-groupby"].forEach(id => $(id).addEventListener("change", onFilterChange));
    $("dump-search").addEventListener("input", e => { S.search = e.target.value; renderParamTable(); });
    $("dump-level").addEventListener("change", e => { S.level = e.target.value; render(); });
    render();
  }

  document.addEventListener("DOMContentLoaded", init);
  window.DumpAnalyzer = { pickFile, sortBy, toggleEmpty, exportCsv, clear, onShow, _state: S };
})();
