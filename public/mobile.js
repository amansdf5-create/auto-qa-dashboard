// Traya Auto QA mobile app: every dashboard feature in app screens.
// Same API and the same formulas as the dashboard:
//   recall = TP / (TP + FF), specificity = TF / (TF + FP), agreement = (TP + TF) / (TP + TF + FF + FP)
// Transcript errors are excluded. Verdict codes: 1 Pass, 2 Fail, 3 NA, 0 none.
// Weeks follow the Traya rule: days 1-7, 8-14, 15-21, 22 to month end.
(function () {
  "use strict";

  // ---------------------------------------------------------------------------------------------
  // Helpers
  // ---------------------------------------------------------------------------------------------
  const $ = id => document.getElementById(id);
  const esc = s => String(s === undefined || s === null ? "" : s).replace(/[&<>"']/g, c => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
  const fmt = n => (n === null || n === undefined || !isFinite(n) ? "--" : Number(n).toFixed(1));
  const fmt2 = n => (n === null || n === undefined || !isFinite(n) ? "--" : (Math.round(n * 100) / 100).toFixed(2));
  const fmtInt = n => Number(n || 0).toLocaleString("en-IN");
  const pct = (a, b) => (b > 0 ? (a / b) * 100 : null);
  const MON = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];
  const labelMonth = key => { const [y, m] = key.split("-").map(Number); return `${MON[m - 1]} '${String(y).slice(-2)}`; };
  const prettyDate = iso => { if (!/^\d{4}-\d{2}-\d{2}$/.test(iso || "")) return iso || ""; const [y, m, d] = iso.split("-").map(Number); return `${d} ${MON[m - 1]} ${y}`; };
  const isAdmin = () => S.role === "admin";
  const store = {
    get(k, d) { try { const v = localStorage.getItem("taqa_" + k); return v === null ? d : v; } catch { return d; } },
    set(k, v) { try { if (v === null) localStorage.removeItem("taqa_" + k); else localStorage.setItem("taqa_" + k, v); } catch { /* storage off */ } }
  };

  const S = {
    role: null,
    segments: [],
    segmentId: store.get("segment", ""),
    period: "all",           // "all", a month "YYYY-MM", or "custom" (from / to below)
    F: { from: "", to: "", auditor: "", param: "", excludeErrors: true, includeNA: false, onlyMismatch: false },
    tab: "overview",
    page: null,              // a Tools page shown on top of the Tools tab
    accView: "parameters",
    sort: "recall",
    full: {},
    view: null,
    targets: { recall: 90, spec: 80, floorPass: 10, floorFail: 5 },
    pipe: {}, pipeFilter: "all",
    callFilter: "all", callLimit: 40,
    dump: null,              // { id, upload, summary }
    review: { preview: null, mail: null, recipients: [] },
    vr: { config: null }
  };

  async function api(url, opts = {}) {
    const headers = { ...(opts.body && typeof opts.body === "string" ? { "Content-Type": "application/json" } : {}), ...(opts.headers || {}) };
    const res = await fetch(url, { credentials: "same-origin", ...opts, headers });
    if (res.status === 401) { showLogin("Your session ended. Sign in again."); throw new Error("Signed out"); }
    return res;
  }
  async function apiJson(url, opts) {
    const res = await api(url, opts);
    const body = await res.json().catch(() => ({}));
    return { ok: res.ok, status: res.status, body };
  }
  const post = (url, data) => apiJson(url, { method: "POST", body: JSON.stringify(data || {}) });

  function toast(msg) {
    const t = $("toast");
    t.textContent = msg;
    t.classList.remove("hidden");
    clearTimeout(toast._t);
    toast._t = setTimeout(() => t.classList.add("hidden"), 3000);
  }

  // Two taps to confirm anything that sends email or changes data (no browser dialogs in the app)
  function confirmTap(btn, label, action) {
    if (btn.dataset.armed === "1") {
      btn.dataset.armed = "";
      btn.textContent = btn.dataset.label;
      action();
      return;
    }
    btn.dataset.label = btn.textContent;
    btn.dataset.armed = "1";
    btn.textContent = label;
    setTimeout(() => { if (btn.dataset.armed === "1") { btn.dataset.armed = ""; btn.textContent = btn.dataset.label; } }, 6000);
  }

  // ---------------------------------------------------------------------------------------------
  // Sign in
  // ---------------------------------------------------------------------------------------------
  function showLogin(msg) {
    $("app").classList.add("hidden");
    closeSheet();
    $("screen-login").classList.remove("hidden");
    $("login-error").textContent = msg || "";
    setTimeout(() => $("login-password").focus(), 50);
  }

  $("login-form").addEventListener("submit", async e => {
    e.preventDefault();
    const btn = $("login-submit");
    btn.disabled = true; btn.textContent = "Signing in...";
    try {
      const res = await fetch("/api/auth/login", { method: "POST", credentials: "same-origin", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ password: $("login-password").value }) });
      const body = await res.json().catch(() => ({}));
      if (!res.ok) { $("login-error").textContent = body.error || (res.status === 429 ? "Too many attempts. Try again in a few minutes." : "Wrong password"); return; }
      $("login-password").value = "";
      S.role = body.role;
      await start();
    } catch {
      $("login-error").textContent = "Could not reach the server. Check your connection.";
    } finally {
      btn.disabled = false; btn.textContent = "Sign in";
    }
  });

  // ---------------------------------------------------------------------------------------------
  // Start and segment data
  // ---------------------------------------------------------------------------------------------
  async function start() {
    $("screen-login").classList.add("hidden");
    $("app").classList.remove("hidden");
    document.querySelectorAll(".admin-only").forEach(el => el.classList.toggle("hidden", !isAdmin()));
    $("role-text").textContent = isAdmin() ? "Signed in as admin" : "Signed in as viewer";
    skeleton(true);
    const [segRes, cfgRes] = await Promise.all([api("/api/segments"), isAdmin() ? api("/api/pipeline/config").catch(() => null) : Promise.resolve(null)]);
    const segs = await segRes.json();
    S.segments = (Array.isArray(segs) ? segs : segs.segments || []).filter(s => s.totalCalls > 0);
    if (cfgRes && cfgRes.ok) {
      const c = (await cfgRes.json()).config || {};
      if (c.recall_threshold) S.targets.recall = c.recall_threshold * 100;
      if (c.specificity_threshold) S.targets.spec = c.specificity_threshold * 100;
      if (c.week_floor_pass_side) S.targets.floorPass = c.week_floor_pass_side;
      if (c.week_floor_fail_side) S.targets.floorFail = c.week_floor_fail_side;
    }
    if (!S.segments.some(s => s.id === S.segmentId)) S.segmentId = S.segments[0] ? S.segments[0].id : "";
    loadSync();
    if (isAdmin()) { loadMailStatus(); restoreDump(); }
    if (!isAdmin()) { setAccView("parameters"); goTab("accuracy"); }
    await selectSegment(S.segmentId);
  }

  async function selectSegment(id, { force = false } = {}) {
    if (!id) { $("segment-name").textContent = "No data"; skeleton(false); return; }
    S.segmentId = id;
    store.set("segment", id);
    const seg = S.segments.find(s => s.id === id);
    $("segment-name").textContent = seg ? seg.name : id;
    if (!S.full[id] || force) {
      skeleton(true);
      const res = await api(`/api/segment/${encodeURIComponent(id)}/full`);
      if (!res.ok) { toast("Could not load this segment"); skeleton(false); return; }
      S.full[id] = await res.json();
    }
    const months = S.full[id].availableMonths || [];
    if (/^\d{4}-\d{2}$/.test(S.period) && !months.some(m => m.key === S.period)) S.period = "all";
    if (S.F.auditor && !(S.full[id].auditors || []).includes(S.F.auditor)) S.F.auditor = "";
    if (S.F.param && !(S.full[id].parameters || []).some(p => p.name === S.F.param)) S.F.param = "";
    S.callLimit = 40;
    renderPeriods();
    recompute();
    if (isAdmin() && S.tab === "accuracy" && S.accView === "pipeline") loadPipeline();
  }

  const weekOf = day => (day <= 7 ? 0 : day <= 14 ? 1 : day <= 21 ? 2 : 3);
  const monthEnd = ym => { const [y, m] = ym.split("-").map(Number); return `${ym}-${String(new Date(Date.UTC(y, m, 0)).getUTCDate()).padStart(2, "0")}`; };

  // Date window for a period: a month, a custom range, or everything
  function windowFor(period) {
    if (period === "all") return { from: "", to: "" };
    if (period === "custom") return { from: S.F.from, to: S.F.to };
    return { from: `${period}-01`, to: monthEnd(period) };
  }

  // Same filters and rules as the dashboard (app.js computeView):
  // date range, auditor, calls with mismatches only, calls where one parameter differs,
  // transcript errors excluded per verdict, NA counted in agreement only when Include NA is on.
  function compute(full, period) {
    const F = S.F;
    const { from, to } = windowFor(period);
    const params = full.parameters || [];
    const paramIdx = F.param ? params.findIndex(p => p.name === F.param) : -1;
    const P = params.map(p => ({ name: p.name, tp: 0, tf: 0, ff: 0, fp: 0, tna: 0, fna: 0, errors: 0 }));
    const A = new Map();
    const buckets = new Map();
    const calls = [];
    // Weeks when the window sits inside one month, months otherwise
    const byWeek = Boolean(from && to && from.slice(0, 7) === to.slice(0, 7));
    const bump = (key, which) => {
      let b = buckets.get(key);
      if (!b) { b = { tp: 0, tf: 0, ff: 0, fp: 0, tna: 0, calls: 0 }; buckets.set(key, b); }
      if (which) b[which]++; else b.calls++;
    };
    for (const c of full.calls || []) {
      const date = c[1];
      if (from || to) {
        if (!date) continue;
        if (from && date < from) continue;
        if (to && date > to) continue;
      }
      if (F.auditor && c[2] !== F.auditor) continue;
      if (F.onlyMismatch && !(c[4] > 0)) continue;
      if (paramIdx >= 0) { const t = c[6][paramIdx]; if (!t || t[0] === t[1]) continue; }
      calls.push(c);
      const bKey = !date ? null : byWeek ? `w${weekOf(Number(date.slice(8, 10)))}` : date.slice(0, 7);
      if (bKey) bump(bKey, null);
      let a = A.get(c[2]);
      if (!a) { a = { name: c[2], calls: 0, tp: 0, tf: 0, ff: 0, fp: 0, tna: 0, errors: 0 }; A.set(c[2], a); }
      a.calls++;
      if (c[5] === 1) a.errors++;
      const v = c[6] || [];
      for (let i = 0; i < v.length; i++) {
        const t = v[i];
        if (!t) continue;
        if (t[2] === 1) { P[i].errors++; if (F.excludeErrors) continue; }
        const au = t[0], m = t[1], p = P[i];
        let k = null;
        if (au === 1 && m === 1) k = "tp";
        else if (au === 2 && m === 2) k = "tf";
        else if (au === 2 && m === 1) k = "ff";
        else if (au === 1 && m === 2) k = "fp";
        else if (au === 3 && m === 3) k = "tna";
        else if ((au === 3 && (m === 1 || m === 2)) || (m === 3 && (au === 1 || au === 2))) { p.fna++; continue; }
        if (k) { p[k]++; a[k]++; if (bKey) bump(bKey, k); }
      }
    }
    const na = F.includeNA;
    const agree = x => pct(x.tp + x.tf + (na ? x.tna : 0), x.tp + x.tf + x.ff + x.fp + (na ? x.tna : 0));
    const T = P.reduce((s, p) => ({ tp: s.tp + p.tp, tf: s.tf + p.tf, ff: s.ff + p.ff, fp: s.fp + p.fp, tna: s.tna + p.tna }), { tp: 0, tf: 0, ff: 0, fp: 0, tna: 0 });
    for (const p of P) {
      p.recall = pct(p.tp, p.tp + p.ff);
      p.spec = pct(p.tf, p.tf + p.fp);
      p.acc = agree(p);
      p.audits = p.tp + p.tf + p.ff + p.fp + p.tna + p.fna;
    }
    const auditors = [...A.values()].map(x => ({ ...x, acc: agree(x), recall: pct(x.tp, x.tp + x.ff), spec: pct(x.tf, x.tf + x.fp), mismatches: x.ff + x.fp })).sort((x, y) => y.calls - x.calls);
    const bars = [...buckets.entries()].sort((x, y) => (x[0] < y[0] ? -1 : 1)).map(([key, b]) => ({ key, calls: b.calls, acc: agree(b) }));
    return {
      calls, byWeek,
      acc: agree(T),
      recall: pct(T.tp, T.tp + T.ff),
      spec: pct(T.tf, T.tf + T.fp),
      params: P,
      auditors,
      bars: byWeek ? [0, 1, 2, 3].map(i => bars.find(x => x.key === `w${i}`) || { key: `w${i}`, calls: 0, acc: null }) : bars.slice(-8)
    };
  }

  function recompute() {
    const full = S.full[S.segmentId];
    if (!full) return;
    S.view = compute(full, S.period);
    S.prev = null;
    if (/^\d{4}-\d{2}$/.test(S.period)) {
      const months = (full.availableMonths || []).map(m => m.key);
      const i = months.indexOf(S.period);
      if (i > 0) S.prev = { label: labelMonth(months[i - 1]), view: compute(full, months[i - 1]) };
    }
    skeleton(false);
    renderFilterSummary();
    renderOverview();
    renderParams();
    renderAuditors();
    renderCalls();
  }

  function skeleton(on) { for (const id of ["hero-acc", "recall-val", "spec-val"]) $(id).classList.toggle("skeleton", on); }

  function activeFilterCount() {
    const F = S.F;
    return (S.period === "custom" ? 1 : 0) + (F.auditor ? 1 : 0) + (F.param ? 1 : 0) + (F.excludeErrors ? 0 : 1) + (F.includeNA ? 1 : 0) + (F.onlyMismatch ? 1 : 0);
  }

  function renderPeriods() {
    const months = (S.full[S.segmentId] && S.full[S.segmentId].availableMonths) || [];
    const items = [{ key: "all", label: "All time" }, ...months.slice().reverse().map(m => ({ key: m.key, label: `${m.label} (${fmtInt(m.count)})` }))];
    const n = activeFilterCount();
    $("periods").innerHTML = `<button class="period period-filter ${n ? "has-filters" : ""}" data-openfilters="1" aria-label="Filters${n ? `, ${n} on` : ""}">
        <svg viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" stroke-width="2" aria-hidden="true"><path d="M4 6h16M7 12h10M10 18h4"/></svg>Filters${n ? `<span class="badge">${n}</span>` : ""}</button>` +
      (S.period === "custom" ? `<button class="period active" data-openfilters="1">${esc(prettyDate(S.F.from) || "Start")} to ${esc(prettyDate(S.F.to) || "today")}</button>` : "") +
      items.map(p => `<button class="period ${p.key === S.period ? "active" : ""}" data-period="${esc(p.key)}" aria-pressed="${p.key === S.period}">${esc(p.label)}</button>`).join("");
  }

  function renderFilterSummary() {
    const F = S.F, parts = [];
    if (S.period === "custom") parts.push(`${prettyDate(F.from) || "Start"} to ${prettyDate(F.to) || "today"}`);
    if (F.auditor) parts.push(`Auditor: ${F.auditor}`);
    if (F.param) parts.push(`Differs on: ${F.param}`);
    if (F.onlyMismatch) parts.push("Calls with mismatches only");
    if (!F.excludeErrors) parts.push("Transcript errors included");
    if (F.includeNA) parts.push("NA counted in agreement");
    const el = $("filter-summary");
    el.classList.toggle("hidden", !parts.length || !["overview", "accuracy", "calls"].includes(S.tab) || S.page);
    el.innerHTML = parts.map(p => `<span class="pill">${esc(p)}</span>`).join("") + (parts.length ? `<button class="link" data-clearfilters="1">Clear all</button>` : "");
  }

  function filterSheet() {
    const full = S.full[S.segmentId] || {};
    const F = S.F;
    const range = full.segment ? { min: full.segment.minDate || "", max: full.segment.maxDate || "" } : { min: "", max: "" };
    const sw = (id, label, sub, on) => `<label class="switch-row"><div><b>${label}</b><p class="card-sub">${sub}</p></div><span class="switch"><input type="checkbox" id="${id}" ${on ? "checked" : ""}><span aria-hidden="true"></span></span></label>`;
    openSheet("Filters", `
      <p class="section-label" style="margin-left:0">Dates</p>
      <div class="form-grid">
        <div><label class="field-label" for="f-from">From</label><input type="date" id="f-from" class="input" value="${esc(S.period === "custom" ? F.from : windowFor(S.period).from)}" min="${esc(range.min)}" max="${esc(range.max)}"></div>
        <div><label class="field-label" for="f-to">To</label><input type="date" id="f-to" class="input" value="${esc(S.period === "custom" ? F.to : windowFor(S.period).to)}" min="${esc(range.min)}" max="${esc(range.max)}"></div>
      </div>
      <div class="form-grid">
        <div class="span-2"><label class="field-label" for="f-auditor">Auditor</label><select id="f-auditor" class="input"><option value="">All auditors</option>${(full.auditors || []).map(a => `<option value="${esc(a)}" ${a === F.auditor ? "selected" : ""}>${esc(a)}</option>`).join("")}</select></div>
        <div class="span-2"><label class="field-label" for="f-param">Calls where this parameter differs</label><select id="f-param" class="input"><option value="">Any parameter</option>${(full.parameters || []).map(p => `<option value="${esc(p.name)}" ${p.name === F.param ? "selected" : ""}>${esc(p.name)}</option>`).join("")}</select></div>
      </div>
      <div style="margin-top:8px">
        ${sw("f-errors", "Exclude transcript errors", "Verdicts flagged as transcript errors are left out of every rate", F.excludeErrors)}
        ${sw("f-mismatch", "Only calls with mismatches", "Keep calls where Auto QA and the auditor differ on at least one parameter", F.onlyMismatch)}
        ${sw("f-na", "Count NA in agreement", "Both-NA verdicts count as matches; recall and specificity do not change", F.includeNA)}
      </div>
      <div class="sheet-actions">
        <button class="btn btn-light" data-resetfilters="1">Reset</button>
        <button class="btn btn-dark" data-applyfilters="1">Apply</button>
      </div>`);
  }

  function applyFilters() {
    const from = $("f-from").value, to = $("f-to").value;
    const win = windowFor(S.period);
    // Dates changed by hand become a custom range; otherwise the month chip stays
    if (from !== win.from || to !== win.to) {
      if (from && to && from > to) { toast("The From date is after the To date"); return; }
      S.F.from = from; S.F.to = to;
      S.period = from || to ? "custom" : "all";
    }
    S.F.auditor = $("f-auditor").value;
    S.F.param = $("f-param").value;
    S.F.excludeErrors = $("f-errors").checked;
    S.F.onlyMismatch = $("f-mismatch").checked;
    S.F.includeNA = $("f-na").checked;
    closeSheet();
    S.callLimit = 40;
    renderPeriods();
    recompute();
  }

  function resetFilters() {
    S.F = { from: "", to: "", auditor: "", param: "", excludeErrors: true, includeNA: false, onlyMismatch: false };
    S.period = "all";
    closeSheet();
    renderPeriods();
    recompute();
  }

  // ---------------------------------------------------------------------------------------------
  // Overview
  // ---------------------------------------------------------------------------------------------
  function periodText() {
    if (S.period === "all") return "all time";
    if (S.period === "custom") return `${prettyDate(S.F.from) || "start"} to ${prettyDate(S.F.to) || "today"}`;
    return labelMonth(S.period);
  }

  function status(value, target) {
    if (value === null) return { cls: "", pillCls: "pill", text: "" };
    return value >= target ? { cls: "good", pillCls: "pill pill-good", text: "On target" } : { cls: "bad", pillCls: "pill pill-bad", text: `Below ${Math.round(target)}%` };
  }

  function renderOverview() {
    const v = S.view;
    $("hero-acc").textContent = fmt2(v.acc);
    $("hero-sub").textContent = `${fmtInt(v.calls.length)} audited calls, ${periodText()}`;
    const d = $("hero-delta");
    if (S.prev && S.prev.view.acc !== null && v.acc !== null) {
      const diff = v.acc - S.prev.view.acc;
      d.textContent = `${diff >= 0 ? "+" : ""}${diff.toFixed(2)} pp vs ${S.prev.label}`;
    } else d.textContent = "";
    for (const [key, card, val, pill, target] of [["recall", "card-recall", "recall-val", "recall-pill", S.targets.recall], ["spec", "card-spec", "spec-val", "spec-pill", S.targets.spec]]) {
      const st = status(v[key], target);
      $(val).textContent = fmt2(v[key]);
      $(card).className = `card metric ${st.cls}`;
      $(pill).className = st.pillCls;
      $(pill).textContent = st.text;
    }
    $("trend-title").textContent = v.byWeek ? "Weekly agreement" : "Monthly agreement";
    $("trend-sub").textContent = v.byWeek ? `${periodText()}, weeks by day of month` : `${periodText()}, last 8 months with audits`;
    $("calls-count").textContent = `${fmtInt(v.calls.length)} calls`;
    const vals = v.bars.map(b => b.acc).filter(x => x !== null);
    const lo = vals.length ? Math.max(0, Math.min(...vals) - 8) : 0;
    const best = vals.length ? Math.max(...vals) : null;
    const weekLabels = ["1-7", "8-14", "15-21", "22+"];
    $("trend-bars").innerHTML = v.bars.length ? v.bars.map(b => {
      const h = b.acc === null ? 4 : Math.max(6, ((b.acc - lo) / (100 - lo)) * 100);
      const label = v.byWeek ? weekLabels[Number(b.key.slice(1))] : labelMonth(b.key).split(" ")[0];
      return `<div class="bar-col"><div class="bar ${b.acc !== null && b.acc === best ? "on" : ""}" style="height:${h.toFixed(1)}%">${b.acc !== null ? `<span class="bar-val">${fmt(b.acc)}</span>` : ""}</div><span class="bar-lab">${esc(label)}</span></div>`;
    }).join("") : `<p class="empty">No dated calls in this period</p>`;
    $("trend-bars").setAttribute("aria-label", v.bars.map(b => `${b.key}: ${fmt(b.acc)}%`).join(", "));

    const t = S.targets, flags = [];
    for (const p of v.params) {
      if (p.recall !== null && p.tp + p.ff >= t.floorPass && p.recall < t.recall) flags.push({ p, metric: "Recall", value: p.recall, gap: t.recall - p.recall });
      if (p.spec !== null && p.tf + p.fp >= t.floorFail && p.spec < t.spec) flags.push({ p, metric: "Specificity", value: p.spec, gap: t.spec - p.spec });
    }
    flags.sort((a, b) => b.gap - a.gap);
    $("attention-list").innerHTML = flags.slice(0, 5).map(f => `
      <li><button class="row" data-param="${esc(f.p.name)}">
        <div class="row-main">
          <div class="row-title">${esc(f.p.name)}</div>
          <div class="row-sub">${f.metric} below ${Math.round(f.metric === "Recall" ? t.recall : t.spec)}% target</div>
          <div class="progress"><span class="bad" style="width:${Math.max(2, f.value).toFixed(1)}%"></span></div>
        </div>
        <div class="row-right"><div class="row-value">${fmt(f.value)}%</div><span class="pill pill-bad">${f.metric}</span></div>
      </button></li>`).join("") || `<li class="empty">Every parameter is on target for this period</li>`;
  }

  // ---------------------------------------------------------------------------------------------
  // Accuracy: parameters, auditors, pipeline
  // ---------------------------------------------------------------------------------------------
  function renderParams() {
    if (!S.view) return;
    const q = $("param-search").value.trim().toLowerCase();
    const list = S.view.params.filter(p => p.audits > 0 && (!q || p.name.toLowerCase().includes(q)));
    const key = S.sort === "spec" ? "spec" : "recall";
    list.sort(S.sort === "name" ? (a, b) => a.name.localeCompare(b.name) : (a, b) => (a[key] === null ? 1 : b[key] === null ? -1 : a[key] - b[key]));
    $("param-list").innerHTML = list.map(p => {
      const rBad = p.recall !== null && p.recall < S.targets.recall, sBad = p.spec !== null && p.spec < S.targets.spec;
      return `<li><button class="row" data-param="${esc(p.name)}">
        <div class="row-main">
          <div class="row-title">${esc(p.name)}</div>
          <div class="row-sub">Recall <b class="${rBad ? "bad-text" : ""}">${fmt(p.recall)}%</b> · Specificity <b class="${sBad ? "bad-text" : ""}">${fmt(p.spec)}%</b> · ${fmtInt(p.ff + p.fp)} mismatches</div>
          <div class="progress"><span class="${rBad || sBad ? "bad" : ""}" style="width:${Math.max(2, (S.sort === "spec" ? p.spec : p.recall) || 0).toFixed(1)}%"></span></div>
        </div>
        <svg viewBox="0 0 24 24" width="18" height="18" fill="none" stroke="currentColor" stroke-width="2" aria-hidden="true"><path d="M9 6l6 6-6 6"/></svg>
      </button></li>`;
    }).join("") || `<li class="empty">No parameters match</li>`;
  }

  function renderAuditors() {
    if (!S.view) return;
    $("auditor-list").innerHTML = S.view.auditors.map(a => `
      <li><button class="row" data-auditor="${esc(a.name)}">
        <div class="row-main">
          <div class="row-title">${esc(a.name || "Unknown")}</div>
          <div class="row-sub">${fmtInt(a.calls)} calls · Recall ${fmt(a.recall)}% · Specificity ${fmt(a.spec)}% · ${fmtInt(a.mismatches)} mismatches</div>
        </div>
        <div class="row-right"><div class="row-value">${fmt(a.acc)}%</div><div class="row-sub">agreement</div></div>
      </button></li>`).join("") || `<li class="empty">No auditors in this period</li>`;
  }

  async function loadPipeline() {
    const id = S.segmentId;
    const months = $("pipe-months").value;
    const key = `${id}|${months}|${(S.full[id] || {}).segment ? S.full[id].segment.totalCalls : ""}`;
    if (!S.pipe[key]) {
      $("pipe-list").innerHTML = `<li class="empty">Loading the pipeline...</li>`;
      const r = await apiJson(`/api/pipeline/data?segment=${encodeURIComponent(id)}${months ? `&months=${months}` : ""}`);
      if (!r.ok) { $("pipe-list").innerHTML = `<li class="empty">${esc(r.body.error || "Could not load the pipeline")}</li>`; return; }
      S.pipe[key] = r.body;
    }
    S.pipeData = S.pipe[key];
    renderPipeline();
  }

  const stClass = s => `pill st-${String(s || "").toLowerCase().replace(/[^a-z]+/g, "-")}`;

  function renderPipeline() {
    const d = S.pipeData;
    if (!d) return;
    const months = (d.configured_months || []).map(m => m.label).join(", ");
    const th = (d.run_meta && d.run_meta.thresholds) || {};
    $("pipe-sub").textContent = `${months}. Targets: recall ${th.recall_target || "90%"}, specificity ${th.specificity_target || "80%"}.`;
    const counts = d.statusCounts || {};
    const order = ["Chronic", "Regressing", "Intermittent", "Over-corrected", "Improving", "Stable", "Low sample"];
    const total = (d.param_status || []).length;
    $("pipe-status").innerHTML = `<button class="chip-sm ${S.pipeFilter === "all" ? "active" : ""}" data-pipe="all" role="radio" aria-checked="${S.pipeFilter === "all"}">All<span class="count">${total}</span></button>` +
      order.filter(s => counts[s]).map(s => `<button class="chip-sm ${S.pipeFilter === s ? "active" : ""}" data-pipe="${esc(s)}" role="radio" aria-checked="${S.pipeFilter === s}">${esc(s)}<span class="count">${counts[s]}</span></button>`).join("");
    const rank = s => { const i = order.indexOf(s); return i < 0 ? 99 : i; };
    const rows = (d.param_status || []).filter(p => S.pipeFilter === "all" || p.overall_status === S.pipeFilter)
      .sort((a, b) => rank(a.overall_status) - rank(b.overall_status) || b.weeks_below - a.weeks_below);
    $("pipe-list").innerHTML = rows.map(p => `
      <li><button class="row" data-pipeparam="${esc(p.param)}">
        <div class="row-main">
          <div class="row-title">${esc(p.param)}</div>
          <div class="row-sub">Recall: ${esc(p.recall_status)} · Specificity: ${esc(p.specificity_status)} · ${p.weeks_below} of ${p.weeks_judged} weeks below</div>
        </div>
        <span class="${stClass(p.overall_status)}">${esc(p.overall_status)}</span>
      </button></li>`).join("") || `<li class="empty">No parameters with this status</li>`;
  }

  function pipeSheet(name) {
    const d = S.pipeData;
    const p = d && d.param_status.find(x => x.param === name);
    if (!p) return;
    const months = d.configured_months || [];
    const cell = (v, flag, judged) => v === null || v === undefined ? "--" : `${(v * 100).toFixed(1)}%${!judged ? " (low sample)" : flag ? " (below)" : ""}`;
    const fails = (d.failures || []).filter(f => f.param === name);
    openSheet(name, `
      <p><span class="${stClass(p.overall_status)}">${esc(p.overall_status)}</span></p>
      <div class="detail-rows">
        ${months.map(m => `<div class="detail-row"><span>${esc(m.label)}</span><span>Recall ${cell(p[`${m.key}_recall`], p[`${m.key}_recall_flag`], p[`${m.key}_recall_judged`])} · Specificity ${cell(p[`${m.key}_specificity`], p[`${m.key}_specificity_flag`], p[`${m.key}_specificity_judged`])}</span></div>`).join("")}
        <div class="detail-row"><span>Weeks below target</span><span>${p.weeks_below} of ${p.weeks_judged}</span></div>
        <div class="detail-row"><span>False fails</span><span>${fmtInt(p.false_fails)}</span></div>
        <div class="detail-row"><span>False passes</span><span>${fmtInt(p.false_passes)}</span></div>
      </div>
      ${p.action ? `<article class="email-box" style="margin-top:14px"><b>Recommended action</b><p style="margin-top:6px">${esc(p.action)}</p></article>` : ""}
      ${fails.map(f => `<article class="email-box" style="margin-top:10px"><b>${esc(f.metric)}: ${esc(f.status)}</b><p style="margin-top:6px">${esc(f.reason)}</p><p>${esc(f.observation)}</p><p><b>Next step:</b> ${esc(f.next_step)}</p></article>`).join("")}`);
  }

  // ---------------------------------------------------------------------------------------------
  // Calls
  // ---------------------------------------------------------------------------------------------
  function renderCalls() {
    if (!S.view) return;
    const q = $("call-search").value.trim().toLowerCase();
    const list = S.view.calls.filter(c => {
      if (S.callFilter === "mismatch" && !(c[4] > 0)) return false;
      if (S.callFilter === "error" && c[5] !== 1) return false;
      return !q || String(c[0]).toLowerCase().includes(q) || String(c[2]).toLowerCase().includes(q);
    }).sort((a, b) => (a[1] < b[1] ? 1 : a[1] > b[1] ? -1 : 0));
    $("calls-hint").textContent = `${fmtInt(list.length)} call${list.length === 1 ? "" : "s"}, ${periodText()}, newest first`;
    $("call-list").innerHTML = list.slice(0, S.callLimit).map(c => `
      <li><button class="row" data-call="${esc(c[0])}">
        <div class="row-main">
          <div class="row-title">${esc(c[0])}</div>
          <div class="row-sub">${esc(prettyDate(c[1]) || "No date")} · ${esc(c[2] || "Unknown auditor")}${c[5] === 1 ? " · transcript error" : ""}</div>
        </div>
        ${c[4] > 0 ? `<span class="pill pill-bad">${c[4]} mismatch${c[4] === 1 ? "" : "es"}</span>` : `<span class="pill pill-good">All match</span>`}
      </button></li>`).join("") || `<li class="empty">No calls match</li>`;
    $("calls-more").classList.toggle("hidden", list.length <= S.callLimit);
  }

  const vLabel = v => ({ pass: "Pass", fail: "Fail", na: "NA" }[String(v || "").toLowerCase()] || "None");
  const vCls = v => ({ pass: "v-pass", fail: "v-fail", na: "v-na" }[String(v || "").toLowerCase()] || "v-none");

  async function callSheet(callId) {
    openSheet(callId, `<p class="empty">Loading the call...</p>`);
    S.sheetCall = callId;
    const r = await apiJson(`/api/call/${encodeURIComponent(S.segmentId)}/${encodeURIComponent(callId)}`);
    if (!r.ok) { $("sheet-body").innerHTML = `<p class="empty">${esc(r.body.error || "Could not load the call")}</p>`; return; }
    if (S.sheetCall !== callId) return; // closed or replaced while loading
    const c = r.body;
    const params = (c.parameters || []).slice().sort((a, b) => Number(a.isMatch) - Number(b.isMatch));
    $("sheet-body").innerHTML = `
      <div class="detail-rows">
        <div class="detail-row"><span>Date</span><span>${esc(prettyDate(c.date) || c.rawDate || "--")}</span></div>
        <div class="detail-row"><span>Auditor</span><span>${esc(c.auditor || "--")}</span></div>
        <div class="detail-row"><span>Call length</span><span>${esc(c.aht || "--")}</span></div>
        <div class="detail-row"><span>Mismatches</span><span>${fmtInt(c.mismatchCount)}</span></div>
      </div>
      ${isAdmin() ? `<label class="switch-row"><div><b>Transcript error on this call</b><p class="card-sub">Excluded from every rate when on</p></div><span class="switch"><input type="checkbox" data-callerror="${esc(c.callId)}" ${c.hasTranscriptError ? "checked" : ""}><span aria-hidden="true"></span></span></label>` : ""}
      <p class="section-label">Auto QA vs manual audit</p>
      <div>${params.map(p => `
        <div class="param-row ${p.isMatch ? "" : "mismatch"}">
          <div>
            <div class="param-name">${esc(p.name)}</div>
            ${isAdmin() ? `<label class="mini-toggle"><input type="checkbox" data-paramerror="${esc(p.name)}" data-callid="${esc(c.callId)}" ${p.transcriptError ? "checked" : ""}> Transcript error</label>` : p.transcriptError ? `<div class="param-sub">Transcript error</div>` : ""}
          </div>
          <div style="text-align:center"><div class="param-sub">Auto</div><span class="v ${vCls(p.auto)}">${vLabel(p.auto)}</span></div>
          <div style="text-align:center"><div class="param-sub">Manual</div><span class="v ${vCls(p.manual)}">${vLabel(p.manual)}</span></div>
        </div>`).join("")}</div>`;
  }

  async function toggleError({ callId, paramName = null, isError }) {
    const r = await post("/api/transcript-error/toggle", { segmentId: S.segmentId, callId, paramName, isError });
    if (!r.ok) { toast(r.body.error || "Could not save"); return; }
    toast(isError ? "Marked as transcript error" : "Transcript error removed");
    S.pipe = {};
    await selectSegment(S.segmentId, { force: true });
    if (S.sheetCall === callId && !$("sheet").classList.contains("hidden")) callSheet(callId);
  }

  // ---------------------------------------------------------------------------------------------
  // Tools: Parameter Summary
  // ---------------------------------------------------------------------------------------------
  function segDisplay(code) {
    const c = String(code || "").toUpperCase();
    let m = c.match(/^O(\d+)\+?_?(MALE|FEMALE)/);
    if (m) return `O${m[1]} ${m[2] === "MALE" ? "Male" : "Female"}`;
    m = c.match(/^PC_?(MALE|FEMALE)/);
    if (m) return `PC ${m[1] === "MALE" ? "Male" : "Female"}`;
    m = c.match(/^PRE_?SALES_?(MALE|FEMALE)/);
    if (m) return `Presales ${m[1] === "MALE" ? "Male" : "Female"}`;
    return String(code || "");
  }

  function restoreDump() {
    const saved = store.get("dump", "");
    if (!saved) return;
    try {
      const d = JSON.parse(saved);
      if (Date.now() - d.at > 55 * 60 * 1000) { store.set("dump", null); return; }
      S.dump = { id: d.id, name: d.name, upload: null, summary: null, stale: true };
    } catch { store.set("dump", null); }
  }

  function uploadDump(file) {
    if (!file) return;
    if (file.size > 20 * 1024 * 1024) { $("dump-status").textContent = "This file is over 20 MB."; return; }
    const bar = $("dump-progress"), span = bar.querySelector("span");
    bar.classList.remove("hidden"); span.style.width = "0%";
    $("dump-status").textContent = `Uploading ${file.name}...`;
    $("dump-file-label").textContent = "Uploading...";
    const xhr = new XMLHttpRequest();
    xhr.open("POST", `/api/dump/upload?name=${encodeURIComponent(file.name)}`);
    xhr.withCredentials = true;
    xhr.setRequestHeader("Content-Type", "application/octet-stream");
    xhr.upload.onprogress = e => { if (e.lengthComputable) span.style.width = `${Math.round((e.loaded / e.total) * 100)}%`; };
    xhr.upload.onload = () => { $("dump-status").textContent = "Analysing..."; };
    xhr.onerror = () => { $("dump-status").textContent = "Upload failed: could not reach the server."; $("dump-file-label").textContent = "Choose file"; bar.classList.add("hidden"); };
    xhr.onload = () => {
      bar.classList.add("hidden");
      $("dump-file-label").textContent = "Choose another file";
      let body = {};
      try { body = JSON.parse(xhr.responseText); } catch { /* not json */ }
      if (xhr.status === 401) return showLogin("Your session ended. Sign in again.");
      if (xhr.status !== 200) { $("dump-status").textContent = body.error || `Upload failed (${xhr.status})`; return; }
      S.dump = { id: body.id, name: body.file && body.file.name, upload: body, summary: body.summary };
      store.set("dump", JSON.stringify({ id: body.id, name: S.dump.name, at: Date.now() }));
      S.review.preview = null;
      $("dump-status").textContent = `${fmtInt(body.meta.calls)} calls and ${body.meta.parameters} parameters read.`;
      fillSummaryFilters();
      renderSummary();
    };
    xhr.send(file);
  }

  function fillSummaryFilters() {
    const u = S.dump.upload;
    const f = u.facets || {};
    $("sum-seg").innerHTML = `<option value="">All segments</option>` + (f.templates || []).map(t => `<option value="${esc(t)}">${esc(segDisplay(t))}</option>`).join("");
    $("sum-agent").innerHTML = `<option value="">All agents</option>` + (f.agents || []).map(a => `<option value="${esc(a)}">${esc(a)}</option>`).join("");
    const r = u.meta.dateRange;
    for (const id of ["sum-from", "sum-to"]) { $(id).value = ""; $(id).min = r ? r.from : ""; $(id).max = r ? r.to : ""; }
    $("sum-level").value = "calls";
    $("sum-level-wrap").classList.toggle("hidden", !(u.summary.totals && u.summary.totals.checks));
    $("sum-group").value = "";
    const f2 = u.facets || {};
    for (const opt of $("sum-group").options) {
      const need = { day: !!r, week: !!r, month: !!r, agent: (f2.agents || []).length > 0, auditor: (f2.auditors || []).length > 0, template: (f2.templates || []).length > 0 };
      if (opt.value) opt.disabled = !need[opt.value];
    }
  }

  function summaryQuery() {
    const q = new URLSearchParams({ source: (S.dump.upload && S.dump.upload.sources && S.dump.upload.sources[0]) || "dump" });
    for (const [k, id] of [["template", "sum-seg"], ["agent", "sum-agent"], ["from", "sum-from"], ["to", "sum-to"], ["groupBy", "sum-group"]]) { const v = $(id).value; if (v) q.set(k, v); }
    return q.toString();
  }

  async function refreshSummary() {
    if (!S.dump) return;
    const r = await apiJson(`/api/dump/${encodeURIComponent(S.dump.id)}/summary?${summaryQuery()}`);
    if (r.status === 404) { clearDump("This upload has expired. Upload the file again."); return; }
    if (!r.ok) { toast(r.body.error || "Could not refresh"); return; }
    S.dump.summary = r.body;
    renderSummary();
  }

  function renderSummary() {
    const has = S.dump && S.dump.upload;
    $("sum-result").classList.toggle("hidden", !has);
    if (!has) {
      if (S.dump && S.dump.stale) $("dump-status").textContent = `Your last upload (${S.dump.name || "export"}) is still on the server for review emails. Upload again to see its summary here.`;
      return;
    }
    const u = S.dump.upload, s = S.dump.summary;
    const checks = $("sum-level").value === "checks";
    // "Sub-parameter checks" reads each parameter's summed checks, as on the dashboard
    const view = p => (checks && p.checks ? { ...p, pass: p.checks.pass, fail: p.checks.fail, na: p.checks.na, null: 0, passPct: p.checks.passPct, failPct: p.checks.failPct, naPct: p.checks.naPct, passRateExNa: p.checks.passRateExNa, evaluated: p.checks.total } : p);
    const t = checks && s.totals.checks ? s.totals.checks : s.totals;
    $("sum-file").textContent = u.file.name;
    $("sum-meta").textContent = `${fmtInt(u.meta.calls)} calls${u.meta.dateRange ? ` · ${prettyDate(u.meta.dateRange.from)} to ${prettyDate(u.meta.dateRange.to)}` : ""}`;
    const kpi = (label, value, sub) => `<article class="card metric kpi-sm"><span class="metric-label">${label}</span><p class="metric-value">${value}</p><p class="metric-sub">${sub}</p></article>`;
    $("sum-kpis").innerHTML = [
      kpi("Calls in view", fmtInt(s.calls), "after filters"),
      kpi("Pass rate excl. NA", `${fmt(t.passRateExNa)}<small>%</small>`, "Pass ÷ (Pass + Fail)"),
      kpi("Fail", `${fmt(t.failPct)}<small>%</small>`, `${fmtInt(t.fail)} verdicts`),
      kpi("NA", `${fmt(t.naPct)}<small>%</small>`, `${fmtInt(t.na)} verdicts`)
    ].join("");
    const withData = s.parameters.map(view).filter(p => p.pass + p.fail + p.na + (p.null || 0) > 0).sort((a, b) => (b.failPct || 0) - (a.failPct || 0));
    const hidden = s.parameters.length - withData.length;
    $("sum-count").textContent = `${withData.length} with data, highest Fail % first${hidden ? ` · ${hidden} with no data hidden` : ""}`;
    $("sum-export").href = `/api/dump/${encodeURIComponent(S.dump.id)}/export.csv?${summaryQuery()}`;
    $("sum-list").innerHTML = withData.map(p => `
      <li><button class="row" data-sumparam="${esc(p.name)}">
        <div class="row-main">
          <div class="row-title">${esc(p.name)}</div>
          <div class="row-sub">Pass ${fmtInt(p.pass)} · Fail ${fmtInt(p.fail)} · NA ${fmtInt(p.na)}${p.null ? ` · Null ${fmtInt(p.null)}` : ""}</div>
          <div class="progress"><span class="${p.failPct >= 30 ? "bad" : ""}" style="width:${Math.max(1, p.failPct || 0).toFixed(1)}%"></span></div>
        </div>
        <div class="row-right"><div class="row-value">${fmt(p.failPct)}%</div><div class="row-sub">fail</div></div>
      </button></li>`).join("") || `<li class="empty">No parameters with data for this filter</li>`;
    renderGroups();
  }

  const GROUP_LABELS = { day: "Day", week: "Week", month: "Month", agent: "Agent", auditor: "Auditor", template: "Segment" };
  function renderGroups() {
    const s = S.dump.summary;
    const card = $("sum-groups-card");
    card.classList.toggle("hidden", !s.groups);
    if (!s.groups) return;
    $("sum-groups-title").textContent = `By ${(GROUP_LABELS[s.filters.groupBy] || "group").toLowerCase()}`;
    $("sum-groups").innerHTML = s.groups.map((g, i) => `
      <li><button class="row" data-sumgroup="${i}">
        <div class="row-main">
          <div class="row-title">${esc(s.filters.groupBy === "template" ? segDisplay(g.key) : g.key)}</div>
          <div class="row-sub">${fmtInt(g.calls)} calls · Pass ${fmt(g.totals.passPct)}% · NA ${fmt(g.totals.naPct)}%${g.criticalFailPct !== null && g.criticalFailPct !== undefined ? ` · Critical fail ${fmt(g.criticalFailPct)}%` : ""}</div>
        </div>
        <div class="row-right"><div class="row-value">${fmt(g.totals.failPct)}%</div><div class="row-sub">fail</div></div>
      </button></li>`).join("");
  }

  function groupSheet(i) {
    const s = S.dump.summary, g = s.groups[i];
    if (!g) return;
    const rows = s.parameters.map((p, idx) => { const [ps, f, n] = g.byParameter[idx]; const ev = ps + f + n; return { name: p.name, pass: ps, fail: f, na: n, failPct: ev ? (f / ev) * 100 : null }; })
      .filter(r => r.failPct !== null).sort((a, b) => b.failPct - a.failPct).slice(0, 12);
    openSheet(s.filters.groupBy === "template" ? segDisplay(g.key) : g.key, `
      <div class="kv">
        <div class="kv-cell"><span>Calls</span><b>${fmtInt(g.calls)}</b></div>
        <div class="kv-cell"><span>Fail</span><b>${fmt(g.totals.failPct)}%</b></div>
      </div>
      <p class="section-label" style="margin-left:0">Parameters with the highest Fail %</p>
      <div class="detail-rows">${rows.map(r => `<div class="detail-row"><span>${esc(r.name)}</span><span>${fmt(r.failPct)}% · ${fmtInt(r.fail)} of ${fmtInt(r.pass + r.fail + r.na)}</span></div>`).join("")}</div>`);
  }

  function summarySheet(name) {
    const p = S.dump && S.dump.summary.parameters.find(x => x.name === name);
    if (!p) return;
    openSheet(name, `
      <div class="kv">
        <div class="kv-cell"><span>Pass</span><b>${fmt(p.passPct)}%</b></div>
        <div class="kv-cell"><span>Fail</span><b>${fmt(p.failPct)}%</b></div>
        <div class="kv-cell"><span>NA</span><b>${fmt(p.naPct)}%</b></div>
        <div class="kv-cell"><span>Pass rate excl. NA</span><b>${fmt(p.passRateExNa)}%</b></div>
      </div>
      <div class="detail-rows">
        ${[["Pass", p.pass], ["Fail", p.fail], ["NA", p.na], ["Null (no verdict)", p.null || 0], ["Calls evaluated", p.evaluated]].map(([k, v]) => `<div class="detail-row"><span>${k}</span><span>${fmtInt(v)}</span></div>`).join("")}
        ${p.avgScore !== undefined && p.avgScore !== null ? `<div class="detail-row"><span>Average score</span><span>${Number(p.avgScore).toFixed(2)}</span></div>` : ""}
      </div>`);
  }

  async function clearDump(msg) {
    if (S.dump && !msg) await api(`/api/dump/${encodeURIComponent(S.dump.id)}`, { method: "DELETE" }).catch(() => {});
    S.dump = null; S.review.preview = null;
    store.set("dump", null);
    $("dump-status").textContent = msg || "Upload removed.";
    $("dump-file-label").textContent = "Choose file";
    renderSummary();
  }

  // ---------------------------------------------------------------------------------------------
  // Tools: Daily Fail Review
  // ---------------------------------------------------------------------------------------------
  async function loadMailStatus() {
    const [m, r] = await Promise.all([apiJson("/api/review/mail-status"), apiJson("/api/review/recipients")]);
    if (m.ok) S.review.mail = m.body;
    if (r.ok) S.review.recipients = r.body.recipients || [];
    renderMailStatus();
  }

  function renderMailStatus() {
    const st = S.review.mail;
    const n = S.review.recipients.length;
    $("qamap-count").textContent = n ? `${n} QA${n === 1 ? "" : "s"} mapped` : "No QAs mapped yet";
    if (!st) return;
    const text = st.ready ? `Sends from ${st.from}${st.transport === "gmail_oauth" ? " (Gmail)" : ""}.` : st.transport === "gmail_oauth" ? "Gmail is not connected. Connect it from More, or from the dashboard on a computer." : "Email sending is not set up on the server yet.";
    $("rv-mail").textContent = text;
    $("gmail-text").textContent = st.transport === "gmail_oauth" ? (st.ready ? `Connected: ${st.from}` : "Not connected. Opens Google sign-in in your browser.") : text;
    $("gmail-connect").classList.toggle("hidden", st.transport !== "gmail_oauth");
    $("gmail-connect").textContent = st.ready ? "Reconnect Gmail" : "Connect Gmail";
    $("rv-qas").textContent = n ? `${n} QA${n === 1 ? "" : "s"} mapped across segments.` : "No QAs mapped yet: add them in QA mapping.";
  }

  async function openReview() {
    loadMailStatus();
    const hasDump = Boolean(S.dump);
    $("rv-need-upload").classList.toggle("hidden", hasDump);
    $("rv-form").classList.toggle("hidden", !hasDump);
    if (!hasDump) { $("rv-result").innerHTML = ""; return; }
    const r = await apiJson(`/api/dump/${encodeURIComponent(S.dump.id)}/review/days`);
    if (r.status === 404) { await clearDump("Your upload expired. Upload today's export again."); return openReview(); }
    const days = (r.body.days || []);
    $("rv-day").innerHTML = days.map(d => `<option value="${esc(d.date)}">${esc(prettyDate(d.date))} (${fmtInt(d.calls)} calls)</option>`).join("") || `<option value="">No dated calls in this file</option>`;
    renderReview();
  }

  async function previewReview() {
    const btn = $("rv-preview");
    btn.disabled = true; btn.textContent = "Preparing...";
    try {
      const r = await post(`/api/dump/${encodeURIComponent(S.dump.id)}/review/preview`, { date: $("rv-day").value, topN: Number($("rv-top").value) || 5, minEvaluated: Number($("rv-min").value) || 10, dueBy: $("rv-due").value });
      if (!r.ok) { toast(r.body.error || "Could not prepare the emails"); return; }
      S.review.preview = r.body;
      if (r.body.mail) S.review.mail = r.body.mail;
      renderMailStatus();
      renderReview();
    } finally {
      btn.disabled = false; btn.textContent = "Preview emails";
    }
  }

  function renderReview() {
    const p = S.review.preview;
    if (!p) { $("rv-result").innerHTML = ""; return; }
    const sentCodes = new Set((p.emails || []).filter(e => e.sent).map(e => e.segmentCode));
    const unsent = (p.emails || []).filter(e => !e.sent);
    const already = new Map((p.alreadySent || []).map(a => [a.segmentCode || a.segment, a]));
    const ready = S.review.mail && S.review.mail.ready;
    $("rv-result").innerHTML = `
      ${(p.warnings || []).length ? `<article class="card"><h2 class="card-title">Not sent</h2><ul class="list">${p.warnings.map(w => `<li class="row-sub" style="padding:6px 0">${esc(w)}</li>`).join("")}</ul></article>` : ""}
      ${(p.emails || []).length > 1 && unsent.length ? `<button class="btn btn-dark btn-block" id="rv-send-all" ${ready ? "" : "disabled"}>Send all ${unsent.length} emails</button>` : ""}
      ${(p.segments || []).map(seg => {
        const email = (p.emails || []).find(e => e.segmentCode === seg.code);
        const sent = email && sentCodes.has(seg.code);
        const prior = already.get(seg.code) || already.get(seg.label);
        return `<article class="card seg-card">
          <div class="card-head"><div><h2 class="card-title">${esc(seg.label)}</h2><p class="card-sub">${fmtInt(seg.calls)} calls that day · ${fmtInt(seg.failedCalls)} to review</p></div>
          ${sent ? `<span class="pill pill-good">Sent</span>` : prior ? `<span class="pill pill-warn">Sent before</span>` : ""}</div>
          <div class="top-params">${(seg.topParameters || []).map(t => `<span class="pill pill-bad">${esc(t.name)}: ${fmt(t.failPct)}%</span>`).join("") || `<span class="row-sub">No parameter met the minimum evaluated calls</span>`}</div>
          ${email ? `<p class="row-sub">To ${esc(email.to.map(t => t.name).join(", "))} · ${esc((email.perQa || []).map(q => `${q.name}: ${q.calls}`).join(", "))}</p>
          <div class="actions">
            <button class="btn btn-light" data-viewemail="${esc(seg.code)}">View email</button>
            <button class="btn btn-dark" data-sendseg="${esc(seg.code)}" ${ready ? "" : "disabled"}>${sent ? "Send again" : "Send"}</button>
          </div>` : `<p class="row-sub">No QA mapped for this segment: add one in QA mapping.</p>`}
        </article>`;
      }).join("")}`;
  }

  function emailSheet(code) {
    const e = S.review.preview && S.review.preview.emails.find(x => x.segmentCode === code);
    if (!e) return;
    const df = e.draftFields || {};
    const nl = s => esc(s || "").replace(/\n/g, "<br>");
    openSheet(e.segment, `
      <div class="detail-rows">
        <div class="detail-row"><span>From</span><span>${esc((S.review.mail && S.review.mail.from) || "")}</span></div>
        <div class="detail-row"><span>To</span><span>${esc(e.to.map(t => t.email).join(", "))}</span></div>
      </div>
      <p style="font-weight:700;margin:14px 0 8px">${esc(e.subject)}</p>
      <div class="email-box">
        ${df.greeting ? `<p>${nl(df.greeting)}</p>` : ""}${df.intro ? `<p>${nl(df.intro)}</p>` : ""}${df.ask ? `<p>${nl(df.ask)}</p>` : ""}${df.note ? `<p>${nl(df.note)}</p>` : ""}
        ${df.topParametersLine ? `<p>${esc(df.topParametersLine)}</p>` : ""}${df.qaSplitLine ? `<p>${esc(df.qaSplitLine)}</p>` : ""}
        <table class="email-table"><thead><tr>${(df.headers || []).map(h => `<th>${esc(h)}</th>`).join("")}</tr></thead>
        <tbody>${(e.groups || df.rows || []).map(g => `<tr><td>${esc(g.parameter)}</td><td class="ids">${(g.callIds || []).map(esc).join("<br>")}</td><td>${esc(g.segment)}</td>${(df.headers || []).length > 4 ? `<td>${esc(g.agent || "")}</td>` : ""}<td>${esc(g.qaName)}</td></tr>`).join("")}</tbody></table>
        ${df.closing ? `<p style="margin-top:10px">${nl(df.closing)}</p>` : ""}
      </div>`);
  }

  async function sendReview(codes, force = false) {
    const p = S.review.preview;
    const r = await post("/api/review/send", { previewId: p.previewId, segmentCodes: codes, force });
    if (r.status === 409) {
      toast(r.body.error || "Already sent");
      const btn = document.querySelector(`[data-sendseg="${CSS.escape(codes[0])}"]`) || $("rv-send-all");
      if (btn) { btn.textContent = "Send again anyway"; btn.dataset.force = "1"; }
      return;
    }
    if (r.status === 404) { toast("The preview expired. Preview again."); S.review.preview = null; renderReview(); return; }
    if (!r.ok && !r.body.results) { toast(r.body.error || "Could not send"); return; }
    for (const res of r.body.results || []) {
      const e = p.emails.find(x => x.segmentCode === res.segmentCode);
      if (e && res.status === "sent") e.sent = true;
    }
    const failed = (r.body.results || []).filter(x => x.status !== "sent");
    toast(failed.length ? `${r.body.sent} sent, ${failed.length} failed: ${failed[0].error}` : `${r.body.sent} email${r.body.sent === 1 ? "" : "s"} sent`);
    renderReview();
  }

  // ---------------------------------------------------------------------------------------------
  // Tools: QA mapping, email format, send log
  // ---------------------------------------------------------------------------------------------
  const DEFAULT_SEGMENTS = ["PC Male", "PC Female", "O1 Male", "O1 Female", "O2 Male", "O2 Female", "O3 Male", "O3 Female", "O4 Male", "O4 Female", "O5 Male", "O5 Female", "Presales Male"];
  const normSeg = s => String(s || "").toLowerCase().replace(/[^a-z0-9]/g, "");
  let QM = [];

  async function openQaMap() {
    const r = await apiJson("/api/review/recipients");
    const list = r.ok ? r.body.recipients || [] : [];
    const segs = [...DEFAULT_SEGMENTS, ...list.flatMap(q => q.segments)];
    const seen = new Map(); QM = [];
    for (const s of segs) { const k = normSeg(s); if (k && !seen.has(k)) { seen.set(k, QM.length); QM.push({ segment: s, qas: [] }); } }
    for (const q of list) for (const s of q.segments) QM[seen.get(normSeg(s))].qas.push({ name: q.name, email: q.email });
    $("qm-msg").textContent = r.body && r.body.source === "saved_temporary" ? "This server has no permanent storage: the mapping can be lost on restart." : "";
    renderQaMap();
  }

  function readQaMap() {
    document.querySelectorAll("#qm-list [data-qmseg]").forEach(card => {
      const m = QM[Number(card.dataset.qmseg)];
      m.qas = [...card.querySelectorAll(".qa-row")].map(r => ({ name: r.querySelector("[data-f=name]").value.trim(), email: r.querySelector("[data-f=email]").value.trim() }));
    });
  }

  function renderQaMap() {
    $("qm-list").innerHTML = QM.map((m, i) => `
      <article class="card" data-qmseg="${i}">
        <div class="card-head"><div><h2 class="card-title">${esc(m.segment)}</h2><p class="card-sub">${m.qas.filter(q => q.email).length} QA${m.qas.filter(q => q.email).length === 1 ? "" : "s"}</p></div>
        <button class="link" data-qmadd="${i}">Add QA</button></div>
        <div class="stack">${m.qas.map((q, j) => `
          <div class="qa-row">
            <input class="input" data-f="name" aria-label="QA name for ${esc(m.segment)}" placeholder="Name" value="${esc(q.name)}" maxlength="80">
            <input class="input" data-f="email" type="email" aria-label="QA email for ${esc(m.segment)}" placeholder="name@traya.health" value="${esc(q.email)}" maxlength="120">
            <button class="icon-btn" data-qmdel="${i}:${j}" aria-label="Remove QA"><svg viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" stroke-width="2" aria-hidden="true"><path d="M6 6l12 12M18 6L6 18"/></svg></button>
          </div>`).join("") || `<p class="row-sub">No QA yet: emails for this segment will not be sent.</p>`}</div>
      </article>`).join("");
  }

  async function saveQaMap() {
    readQaMap();
    const byEmail = new Map();
    for (const m of QM) for (const q of m.qas) {
      if (!q.name && !q.email) continue;
      if (!q.name || !q.email) { $("qm-msg").textContent = `${m.segment}: every QA needs a name and an email.`; return; }
      const k = q.email.toLowerCase();
      if (!byEmail.has(k)) byEmail.set(k, { name: q.name, email: q.email, segments: [] });
      if (!byEmail.get(k).segments.includes(m.segment)) byEmail.get(k).segments.push(m.segment);
    }
    const r = await post("/api/review/recipients", { recipients: [...byEmail.values()] });
    if (!r.ok) { $("qm-msg").textContent = r.body.error || "Could not save"; return; }
    S.review.recipients = r.body.recipients || [];
    renderMailStatus();
    $("qm-msg").textContent = "";
    toast(`Saved ${S.review.recipients.length} QA${S.review.recipients.length === 1 ? "" : "s"}`);
  }

  const TP_FIELDS = [["subject", "Subject", false], ["greeting", "Greeting", false], ["intro", "Opening paragraph", true], ["ask", "What QAs should do", true], ["note", "Extra note (optional)", true], ["closing", "Sign-off", true]];

  async function openTemplate() {
    const r = await apiJson("/api/review/template");
    const t = (r.ok && r.body.template) || {};
    $("tp-fields").innerHTML = TP_FIELDS.map(([k, label, multi]) => `<div><label class="field-label" for="tp-${k}">${label}</label>${multi ? `<textarea id="tp-${k}" class="input" maxlength="1200">${esc(t[k] || "")}</textarea>` : `<input id="tp-${k}" class="input" maxlength="240" value="${esc(t[k] || "")}">`}</div>`).join("");
    $("tp-msg").textContent = "";
  }

  async function saveTemplate(reset) {
    const template = {};
    for (const [k] of TP_FIELDS) template[k] = $(`tp-${k}`).value;
    const r = await post("/api/review/template", reset ? { scope: "all", reset: true } : { scope: "all", template });
    if (!r.ok) { $("tp-msg").textContent = r.body.error || "Could not save"; return; }
    toast(reset ? "Format reset to default" : "Format saved");
    S.review.preview = null;
    if (reset) openTemplate();
  }

  async function openLog() {
    const r = await apiJson("/api/review/log");
    const log = (r.ok && r.body.log) || [];
    $("log-list").innerHTML = log.map(l => `
      <li><div class="row">
        <div class="row-main">
          <div class="row-title">${esc(l.segment || l.segmentCode)} · ${esc(prettyDate(l.date))}</div>
          <div class="row-sub">${esc(new Date(l.at).toLocaleString("en-IN", { day: "numeric", month: "short", hour: "numeric", minute: "2-digit" }))} · ${fmtInt(l.calls)} calls · ${esc(l.to)}</div>
          ${l.error ? `<div class="row-sub bad-text">${esc(l.error)}</div>` : ""}
        </div>
        <span class="pill ${l.status === "sent" ? "pill-good" : "pill-bad"}">${l.status === "sent" ? "Sent" : "Failed"}</span>
      </div></li>`).join("") || `<li class="empty">No review emails sent yet</li>`;
  }

  // ---------------------------------------------------------------------------------------------
  // Tools: Vertical accuracy report
  // ---------------------------------------------------------------------------------------------
  let VR = [];
  async function openVertical() {
    const r = await apiJson("/api/vertical-report/config");
    if (!r.ok) { toast(r.body.error || "Could not load the report settings"); return; }
    S.vr.config = r.body;
    const c = r.body.config;
    $("vr-date").innerHTML = (r.body.dates || []).map(d => `<option value="${esc(d.date)}">${esc(prettyDate(d.date))} (${fmtInt(d.calls)} audits, ${d.segments} segments)</option>`).join("") || `<option value="">No audits found</option>`;
    VR = (c.recipients || []).map(x => ({ ...x }));
    renderVrRecipients();
    $("vr-sched").checked = Boolean(c.schedule && c.schedule.enabled);
    const hh = String(c.schedule.hourIst).padStart(2, "0"), mm = String(c.schedule.minuteIst).padStart(2, "0");
    $("vr-time").value = `${hh}:${mm}`;
    $("vr-sched-text").textContent = c.schedule.enabled ? `Every day at ${hh}:${mm} India time${r.body.alreadySentToday ? ", sent today" : ""}` : "Off";
    $("vr-msg").textContent = "";
    $("vr-log").innerHTML = (r.body.log || []).slice(0, 10).map(l => `
      <li><div class="row"><div class="row-main"><div class="row-title">${esc(prettyDate(l.date))} · ${l.mode === "scheduled" ? "Automatic" : "Manual"}</div>
      <div class="row-sub">${esc(new Date(l.at).toLocaleString("en-IN", { day: "numeric", month: "short", hour: "numeric", minute: "2-digit" }))} · ${fmtInt(l.totalCalls)} audits${l.error ? ` · ${esc(l.error)}` : ""}</div></div>
      <span class="pill ${l.status === "sent" ? "pill-good" : l.status === "waiting" ? "" : "pill-bad"}">${l.status === "sent" ? "Sent" : l.status === "waiting" ? "Waiting" : "Failed"}</span></div></li>`).join("") || `<li class="empty">Not sent yet</li>`;
  }

  function readVr() {
    VR = [...document.querySelectorAll("#vr-recipients .rcpt-row")].map(r => ({ email: r.querySelector("[data-f=email]").value.trim(), type: r.querySelector("[data-f=type]").value, name: "" }));
  }

  function renderVrRecipients() {
    $("vr-recipients").innerHTML = VR.map((x, i) => `
      <div class="rcpt-row">
        <input class="input" data-f="email" type="email" aria-label="Recipient email" placeholder="name@traya.health" value="${esc(x.email)}">
        <select class="input" data-f="type" aria-label="Recipient type">${["to", "cc", "bcc"].map(t => `<option value="${t}" ${x.type === t ? "selected" : ""}>${t.toUpperCase()}</option>`).join("")}</select>
        <button class="icon-btn" data-vrdel="${i}" aria-label="Remove recipient"><svg viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" stroke-width="2" aria-hidden="true"><path d="M6 6l12 12M18 6L6 18"/></svg></button>
      </div>`).join("") || `<p class="row-sub">No recipients yet.</p>`;
  }

  async function saveVertical() {
    readVr();
    const [h, m] = ($("vr-time").value || "20:00").split(":").map(Number);
    const r = await post("/api/vertical-report/config", { recipients: VR.filter(x => x.email), schedule: { enabled: $("vr-sched").checked, hourIst: h, minuteIst: m } });
    if (!r.ok) { $("vr-msg").textContent = r.body.error || "Could not save"; return; }
    toast("Report settings saved");
    openVertical();
  }

  async function previewVertical() {
    const date = $("vr-date").value;
    const r = await post("/api/vertical-report/preview", { date });
    if (!r.ok) { toast(r.body.error || "Could not build the report"); return; }
    const rep = r.body.report;
    const side = (title, rows, key, counts) => `<p class="section-label">${title}</p>${rows.length ? rows.map(x => `<div class="detail-row"><span>${esc(x.name)}</span><span>${fmt(x[key])}% · ${counts(x)}</span></div>`).join("") : `<p class="row-sub">None below 100%</p>`}`;
    $("vr-result").innerHTML = `
      <article class="card card-hero">
        <div class="hero-top"><span class="hero-label">${esc(rep.prettyDate)}</span><span class="pill pill-ghost">${fmtInt(rep.totalCalls)} audits</span></div>
        <div class="grid-2" style="margin-top:14px">
          <div><span class="hero-label">Recall</span><p class="hero-value" style="font-size:40px">${fmt(rep.overallRecall)}<small>%</small></p></div>
          <div><span class="hero-label">Specificity</span><p class="hero-value" style="font-size:40px">${fmt(rep.overallSpecificity)}<small>%</small></p></div>
        </div>
        <p class="hero-sub">${rep.segmentsWithFailures} of ${rep.segmentsWithAudits} segments have parameters below 100%</p>
      </article>
      ${(rep.dataWarnings || []).length ? `<article class="card"><div class="callout callout-bad"><strong>Data warning:</strong> these sheets could not be read, so their segments may be missing audits: ${rep.dataWarnings.map(w => `${esc(w.sheet)} (${esc(w.error)})`).join("; ")}.</div></article>` : ""}
      ${rep.segments.map(sg => `<article class="card">
        <div class="card-head"><div><h2 class="card-title">${esc(sg.name)}</h2><p class="card-sub">${fmtInt(sg.dailyCalls)} audits · Recall ${fmt(sg.overallRecall)}% · Specificity ${fmt(sg.overallSpecificity)}%</p></div></div>
        ${sg.dailyCalls === 0 ? `<p class="row-sub">${sg.stale ? "Not updated: this segment's sheet could not be read, so audits for this day may be missing." : `No audits recorded for this segment on ${esc(rep.prettyDate)}.`}</p>` : `<div class="detail-rows">${side("Lowest recall", sg.lowRecall, "recall", x => `TP ${x.tp} / FF ${x.ff}`)}${side("Lowest specificity", sg.lowSpecificity, "specificity", x => `TF ${x.tf} / FP ${x.fp}`)}</div>`}
      </article>`).join("")}
      <p class="hint">Subject: ${esc(r.body.subject)}</p>
      <button class="btn btn-dark btn-block" id="vr-send" ${r.body.mail && r.body.mail.ready ? "" : "disabled"}>Send this report now</button>`;
  }

  async function sendVertical() {
    const r = await post("/api/vertical-report/send", { date: $("vr-date").value });
    if (!r.ok) { toast(r.body.error || "Could not send"); return; }
    toast(`Report sent to ${r.body.to || "recipients"}`);
    openVertical();
  }

  // ---------------------------------------------------------------------------------------------
  // More
  // ---------------------------------------------------------------------------------------------
  async function loadSync() {
    try {
      const st = await (await api("/api/live-sheet/status")).json();
      const ok = (st.sheets || []).filter(s => s.status === "ok").length;
      const when = st.lastSuccessAt ? new Date(st.lastSuccessAt).toLocaleString("en-IN", { day: "numeric", month: "short", hour: "numeric", minute: "2-digit" }) : "not yet";
      $("sync-text").textContent = st.syncing ? "Syncing the Google Sheets now..." : `${ok} of ${(st.sheets || []).length} sheets synced. Last successful sync: ${when}. Updates every ${st.autoSyncMinutes || 30} minutes.`;
    } catch { $("sync-text").textContent = "Sync status unavailable."; }
  }

  async function syncNow() {
    const r = await apiJson("/api/live-sheet/sync?async=1", { method: "POST" });
    if (!r.ok) { toast(r.body.error || "Could not start the sync"); return; }
    toast(r.body.started ? "Sync started. Numbers refresh when it finishes." : "A sync is already running.");
    $("sync-text").textContent = "Syncing the Google Sheets now...";
    const t = setInterval(async () => {
      const st = await (await api("/api/live-sheet/status")).json().catch(() => ({}));
      if (!st.syncing) { clearInterval(t); loadSync(); S.full = {}; S.pipe = {}; await reloadSegments(); toast("Sync finished"); }
    }, 5000);
  }

  async function reloadSegments() {
    const segs = await (await api("/api/segments")).json();
    S.segments = (Array.isArray(segs) ? segs : segs.segments || []).filter(s => s.totalCalls > 0);
    await selectSegment(S.segmentId, { force: true });
  }

  // ---------------------------------------------------------------------------------------------
  // Bottom sheet
  // ---------------------------------------------------------------------------------------------
  let lastFocus = null;
  function openSheet(title, html) {
    S.sheetCall = null;
    lastFocus = document.activeElement;
    $("sheet-title").textContent = title;
    $("sheet-body").innerHTML = html;
    $("sheet").classList.remove("hidden");
    $("sheet-backdrop").classList.remove("hidden");
    $("sheet").scrollTop = 0;
    $("sheet-close").focus();
  }
  function closeSheet() {
    S.sheetCall = null;
    $("sheet").classList.add("hidden");
    $("sheet-backdrop").classList.add("hidden");
    if (lastFocus && lastFocus.focus) lastFocus.focus();
  }

  function paramSheet(name) {
    const p = S.view && S.view.params.find(x => x.name === name);
    if (!p) return;
    const t = S.targets;
    const cell = (label, v, target) => `<div class="kv-cell"><span>${label}</span><b>${fmt(v)}%</b>${target ? `<span class="pill ${v !== null && v < target ? "pill-bad" : "pill-good"}" style="margin-top:6px">${v !== null && v < target ? "Below" : "Meets"} ${Math.round(target)}% target</span>` : ""}</div>`;
    openSheet(name, `
      <div class="kv">${cell("Recall", p.recall, t.recall)}${cell("Specificity", p.spec, t.spec)}${cell("Agreement", p.acc)}<div class="kv-cell"><span>Mismatches</span><b>${fmtInt(p.ff + p.fp)}</b></div></div>
      <div class="detail-rows">
        ${[["True pass (both Pass)", p.tp], ["True fail (both Fail)", p.tf], ["False fail (Auto Fail, manual Pass)", p.ff], ["False pass (Auto Pass, manual Fail)", p.fp], ["True NA (both NA)", p.tna], ["False NA (one side NA)", p.fna], ["Audits counted", p.audits]].map(([k, v]) => `<div class="detail-row"><span>${k}</span><span>${fmtInt(v)}</span></div>`).join("")}
      </div>
      <p class="footnote" style="margin-top:14px">${esc((S.segments.find(s => s.id === S.segmentId) || {}).name || "")} · ${esc(periodText())} · transcript errors ${S.F.excludeErrors ? "excluded" : "included"}${p.errors ? ` (${fmtInt(p.errors)} flagged)` : ""}</p>`);
  }

  function auditorSheet(name) {
    const a = S.view && S.view.auditors.find(x => x.name === name);
    if (!a) return;
    openSheet(name || "Unknown auditor", `
      <div class="kv">
        <div class="kv-cell"><span>Agreement</span><b>${fmt(a.acc)}%</b></div>
        <div class="kv-cell"><span>Calls</span><b>${fmtInt(a.calls)}</b></div>
        <div class="kv-cell"><span>Recall</span><b>${fmt(a.recall)}%</b></div>
        <div class="kv-cell"><span>Specificity</span><b>${fmt(a.spec)}%</b></div>
      </div>
      <div class="detail-rows">
        ${[["True pass", a.tp], ["True fail", a.tf], ["False fail", a.ff], ["False pass", a.fp], ["Calls with transcript errors", a.errors]].map(([k, v]) => `<div class="detail-row"><span>${k}</span><span>${fmtInt(v)}</span></div>`).join("")}
      </div>
      <button class="btn btn-light btn-block" data-auditorcalls="${esc(a.name)}">See this auditor's calls</button>`);
  }

  function segmentSheet() {
    openSheet("Choose segment", `<ul class="list">${S.segments.map(s => `
      <li><button class="row" data-segment="${esc(s.id)}">
        <div class="row-main"><div class="row-title">${esc(s.name)}</div><div class="row-sub">${fmtInt(s.totalCalls)} calls · Recall ${fmt2(s.overallRecall)}% · Specificity ${fmt2(s.overallSpecificity)}%</div></div>
        <div class="row-right"><div class="row-value">${fmt2(s.overallAccuracy)}%</div></div>
      </button></li>`).join("")}</ul>`);
  }

  // ---------------------------------------------------------------------------------------------
  // Navigation
  // ---------------------------------------------------------------------------------------------
  const TABS = { overview: ["Overview", "Accuracy"], accuracy: ["Accuracy", "Where it differs"], calls: ["Calls", "Call explorer"], tools: ["Tools", "Workflows"], more: ["More", "Settings"] };
  const PAGES = {
    summary: ["Tools", "Parameter Summary", () => renderSummary()],
    review: ["Tools", "Daily Fail Review", () => openReview()],
    qamap: ["Daily Fail Review", "QA mapping", () => openQaMap()],
    template: ["Daily Fail Review", "Email format", () => openTemplate()],
    log: ["Daily Fail Review", "Send log", () => openLog()],
    vertical: ["Tools", "Vertical report", () => openVertical()]
  };
  const ALL_SECTIONS = [...Object.keys(TABS).map(t => `tab-${t}`), ...Object.keys(PAGES).map(p => `page-${p}`)];

  function show(sectionId) { for (const id of ALL_SECTIONS) $(id).classList.toggle("hidden", id !== sectionId); }

  function goTab(tab, { keepPage = false } = {}) {
    if (!isAdmin() && tab !== "accuracy" && tab !== "more") tab = "accuracy";
    S.tab = tab;
    if (!keepPage) S.page = null;
    document.querySelectorAll(".tab-btn").forEach(b => {
      const on = b.dataset.tab === tab;
      b.classList.toggle("active", on);
      if (on) b.setAttribute("aria-current", "page"); else b.removeAttribute("aria-current");
    });
    $("btn-back").classList.add("hidden");
    $("top-eyebrow").textContent = TABS[tab][0];
    $("top-title").textContent = TABS[tab][1];
    const usesSegment = ["overview", "accuracy", "calls"].includes(tab);
    $("btn-segment").classList.toggle("hidden", !usesSegment);
    $("periods").classList.toggle("hidden", !(usesSegment && !(tab === "accuracy" && S.accView === "pipeline")));
    show(`tab-${tab}`);
    renderFilterSummary();
    if (tab === "accuracy" && S.accView === "pipeline") loadPipeline();
    if (tab === "more") { loadSync(); if (isAdmin()) loadMailStatus(); }
    window.scrollTo({ top: 0 });
  }

  function goPage(page) {
    if (!PAGES[page]) return;
    if (!isAdmin()) return;
    const from = S.page;
    S.tab = "tools";
    S.page = page;
    S.pageBack = ["qamap", "template", "log"].includes(page) && from === "review" ? "review" : null;
    document.querySelectorAll(".tab-btn").forEach(b => b.classList.toggle("active", b.dataset.tab === "tools"));
    $("btn-back").classList.remove("hidden");
    $("btn-segment").classList.add("hidden");
    $("periods").classList.add("hidden");
    $("top-eyebrow").textContent = PAGES[page][0];
    $("top-title").textContent = PAGES[page][1];
    show(`page-${page}`);
    $("filter-summary").classList.add("hidden");
    PAGES[page][2]();
    window.scrollTo({ top: 0 });
  }

  function goBack() {
    if (S.pageBack) { const b = S.pageBack; S.pageBack = null; goPage(b); }
    else goTab("tools");
  }

  function setAccView(view) {
    if (!isAdmin()) view = "parameters";
    S.accView = view;
    document.querySelectorAll("[data-acc]").forEach(b => { const on = b.dataset.acc === view; b.classList.toggle("active", on); b.setAttribute("aria-selected", String(on)); });
    for (const v of ["parameters", "auditors", "pipeline"]) $(`acc-${v}`).classList.toggle("hidden", v !== view);
    $("periods").classList.toggle("hidden", view === "pipeline");
    $("filter-summary").classList.toggle("hidden", view === "pipeline" || !activeFilterCount());
    if (view === "pipeline") loadPipeline();
  }

  // Android back button and browser Back: close the sheet, then leave a tool page, then go home
  window.addEventListener("popstate", () => {
    if (!$("sheet").classList.contains("hidden")) { closeSheet(); history.pushState({ app: 1 }, ""); return; }
    if (S.page) { goBack(); history.pushState({ app: 1 }, ""); return; }
    const homeTab = isAdmin() ? "overview" : "accuracy";
    if (S.tab !== homeTab) { goTab(homeTab); history.pushState({ app: 1 }, ""); return; }
  });

  // ---------------------------------------------------------------------------------------------
  // Events
  // ---------------------------------------------------------------------------------------------
  document.addEventListener("click", e => {
    const el = e.target.closest("button, a");
    if (!el) return;
    const d = el.dataset;
    if (d.tab) goTab(d.tab);
    else if (d.goto) goTab(d.goto);
    else if (d.page) goPage(d.page);
    else if (d.period) { S.period = d.period; if (d.period !== "custom") { S.F.from = ""; S.F.to = ""; } S.callLimit = 40; renderPeriods(); recompute(); }
    else if (d.openfilters) filterSheet();
    else if (d.applyfilters) applyFilters();
    else if (d.resetfilters || d.clearfilters) resetFilters();
    else if (d.param) paramSheet(d.param);
    else if (d.auditor !== undefined) auditorSheet(d.auditor);
    else if (d.auditorcalls !== undefined) { closeSheet(); $("call-search").value = d.auditorcalls; goTab("calls"); renderCalls(); }
    else if (d.segment) { closeSheet(); selectSegment(d.segment); }
    else if (d.sort) {
      S.sort = d.sort;
      document.querySelectorAll("[data-sort]").forEach(b => { const on = b === el; b.classList.toggle("active", on); b.setAttribute("aria-checked", String(on)); });
      renderParams();
    }
    else if (d.acc) setAccView(d.acc);
    else if (d.pipe) { S.pipeFilter = d.pipe; renderPipeline(); }
    else if (d.pipeparam) pipeSheet(d.pipeparam);
    else if (d.callfilter) {
      S.callFilter = d.callfilter; S.callLimit = 40;
      document.querySelectorAll("[data-callfilter]").forEach(b => { const on = b === el; b.classList.toggle("active", on); b.setAttribute("aria-pressed", String(on)); });
      renderCalls();
    }
    else if (d.call) callSheet(d.call);
    else if (d.sumparam) summarySheet(d.sumparam);
    else if (d.sumgroup !== undefined) groupSheet(Number(d.sumgroup));
    else if (d.viewemail) emailSheet(d.viewemail);
    else if (d.sendseg) confirmTap(el, d.force ? "Tap again: send again" : "Tap again to send", () => sendReview([d.sendseg], d.force === "1"));
    else if (d.qmadd !== undefined) { readQaMap(); QM[Number(d.qmadd)].qas.push({ name: "", email: "" }); renderQaMap(); }
    else if (d.qmdel) { readQaMap(); const [i, j] = d.qmdel.split(":").map(Number); QM[i].qas.splice(j, 1); renderQaMap(); }
    else if (d.vrdel !== undefined) { readVr(); VR.splice(Number(d.vrdel), 1); renderVrRecipients(); }
    else if (el.id === "rv-send-all") {
      const p = S.review.preview;
      confirmTap(el, el.dataset.force ? "Tap again: send all again" : "Tap again to send all", () => sendReview(p.emails.filter(x => !x.sent).map(x => x.segmentCode), el.dataset.force === "1"));
    }
    else if (el.id === "vr-send") confirmTap(el, "Tap again to send the report", sendVertical);
  });

  document.addEventListener("change", e => {
    const t = e.target;
    if (t.dataset.callerror) toggleError({ callId: t.dataset.callerror, isError: t.checked });
    else if (t.dataset.paramerror) toggleError({ callId: t.dataset.callid, paramName: t.dataset.paramerror, isError: t.checked });
  });

  $("btn-segment").addEventListener("click", segmentSheet);
  $("btn-back").addEventListener("click", goBack);
  $("sheet-close").addEventListener("click", closeSheet);
  $("sheet-backdrop").addEventListener("click", closeSheet);
  document.addEventListener("keydown", e => { if (e.key === "Escape") closeSheet(); });
  $("param-search").addEventListener("input", renderParams);
  let callTimer = null;
  $("call-search").addEventListener("input", () => { clearTimeout(callTimer); callTimer = setTimeout(() => { S.callLimit = 40; renderCalls(); }, 150); });
  $("calls-more").addEventListener("click", () => { S.callLimit += 40; renderCalls(); });
  $("dump-file").addEventListener("change", e => { uploadDump(e.target.files[0]); e.target.value = ""; });
  for (const id of ["sum-seg", "sum-agent", "sum-from", "sum-to", "sum-group"]) $(id).addEventListener("change", refreshSummary);
  $("sum-level").addEventListener("change", renderSummary);
  $("pipe-months").addEventListener("change", loadPipeline);
  $("sum-clear").addEventListener("click", e => confirmTap(e.currentTarget, "Tap again to remove", () => clearDump()));
  $("rv-preview").addEventListener("click", previewReview);
  $("qm-save").addEventListener("click", saveQaMap);
  $("qm-add-seg").addEventListener("click", () => {
    readQaMap();
    const v = $("qm-new-seg").value.trim();
    if (v && !QM.some(m => normSeg(m.segment) === normSeg(v))) QM.push({ segment: v, qas: [{ name: "", email: "" }] });
    $("qm-new-seg").value = "";
    renderQaMap();
  });
  $("tp-save").addEventListener("click", () => saveTemplate(false));
  $("tp-reset").addEventListener("click", e => confirmTap(e.currentTarget, "Tap again to reset", () => saveTemplate(true)));
  $("vr-add").addEventListener("click", () => { readVr(); VR.push({ email: "", type: "to", name: "" }); renderVrRecipients(); });
  $("vr-save").addEventListener("click", saveVertical);
  $("vr-preview").addEventListener("click", previewVertical);
  $("btn-sync").addEventListener("click", e => confirmTap(e.currentTarget, "Tap again to sync now", syncNow));
  $("btn-logout").addEventListener("click", async () => {
    await fetch("/api/auth/logout", { method: "POST", credentials: "same-origin" }).catch(() => {});
    S.full = {}; S.pipe = {}; S.dump = null; store.set("dump", null);
    showLogin("You are signed out.");
  });

  // Start: reuse the existing session if there is one
  history.replaceState({ app: 0 }, "");
  history.pushState({ app: 1 }, "");
  (async () => {
    try {
      const me = await fetch("/api/auth/me", { credentials: "same-origin" });
      if (!me.ok) return showLogin();
      S.role = (await me.json()).role;
      await start();
    } catch {
      showLogin("Could not reach the server. Check your connection.");
    }
  })();
})();
