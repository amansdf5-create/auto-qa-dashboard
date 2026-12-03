// Traya Auto QA mobile app. Same API and the same formulas as the dashboard:
//   recall = TP / (TP + FF), specificity = TF / (TF + FP), agreement = (TP + TF) / (TP + TF + FF + FP)
// Transcript errors are excluded. Verdict codes: 1 Pass, 2 Fail, 3 NA, 0 none.
// Weeks follow the Traya rule: days 1-7, 8-14, 15-21, 22 to month end.
(function () {
  "use strict";

  const $ = id => document.getElementById(id);
  const esc = s => String(s === undefined || s === null ? "" : s).replace(/[&<>"']/g, c => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
  const fmt = n => (n === null || n === undefined || !isFinite(n) ? "--" : Number(n).toFixed(1));
  // Headline numbers use two decimals like the dashboard's cards and sidebar; parameter rows use one
  const fmt2 = n => (n === null || n === undefined || !isFinite(n) ? "--" : (Math.round(n * 100) / 100).toFixed(2));
  const fmtInt = n => Number(n || 0).toLocaleString("en-IN");
  const pct = (a, b) => (b > 0 ? (a / b) * 100 : null);
  const MON = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];
  const store = {
    get(k, d) { try { const v = localStorage.getItem("taqa_" + k); return v === null ? d : v; } catch { return d; } },
    set(k, v) { try { localStorage.setItem("taqa_" + k, v); } catch { /* storage off */ } }
  };

  const S = {
    role: null,
    segments: [],
    segmentId: store.get("segment", ""),
    period: "all",
    tab: "overview",
    sort: "recall",
    full: {},          // segment id -> payload
    view: null,        // computed numbers for the current segment and period
    targets: { recall: 90, spec: 80, floorPass: 10, floorFail: 5 }
  };

  async function api(url, opts = {}) {
    const res = await fetch(url, { credentials: "same-origin", ...opts, headers: { ...(opts.body ? { "Content-Type": "application/json" } : {}), ...(opts.headers || {}) } });
    if (res.status === 401) { showLogin(); throw new Error("Signed out"); }
    return res;
  }

  function toast(msg) {
    const t = $("toast");
    t.textContent = msg;
    t.classList.remove("hidden");
    clearTimeout(toast._t);
    toast._t = setTimeout(() => t.classList.add("hidden"), 2600);
  }

  // ---------------------------------------------------------------------------------------------
  // Sign in
  // ---------------------------------------------------------------------------------------------
  function showLogin(msg) {
    $("app").classList.add("hidden");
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
  // Data
  // ---------------------------------------------------------------------------------------------
  async function start() {
    $("screen-login").classList.add("hidden");
    $("app").classList.remove("hidden");
    $("role-text").textContent = S.role === "admin" ? "Signed in as admin" : "Signed in as viewer";
    skeleton(true);
    const [segRes, cfgRes] = await Promise.all([api("/api/segments"), api("/api/pipeline/config").catch(() => null)]);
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
    renderSegments();
    loadSync();
    await selectSegment(S.segmentId);
  }

  async function selectSegment(id) {
    if (!id) { $("segment-name").textContent = "No data"; skeleton(false); return; }
    S.segmentId = id;
    store.set("segment", id);
    const seg = S.segments.find(s => s.id === id);
    $("segment-name").textContent = seg ? seg.name : id;
    if (!S.full[id]) {
      skeleton(true);
      const res = await api(`/api/segment/${encodeURIComponent(id)}/full`);
      if (!res.ok) { toast("Could not load this segment"); skeleton(false); return; }
      S.full[id] = await res.json();
    }
    const months = S.full[id].availableMonths || [];
    if (S.period !== "all" && !months.some(m => m.key === S.period)) S.period = "all";
    renderPeriods();
    recompute();
    renderSegments();
  }

  function weekOf(day) { return day <= 7 ? 0 : day <= 14 ? 1 : day <= 21 ? 2 : 3; }

  function compute(full, period) {
    const params = full.parameters || [];
    const P = params.map(p => ({ name: p.name, tp: 0, tf: 0, ff: 0, fp: 0, tna: 0, fna: 0 }));
    const buckets = new Map(); // key -> { tp, tf, ff, fp, calls }
    let calls = 0;
    const bump = (key, which) => {
      let b = buckets.get(key);
      if (!b) { b = { tp: 0, tf: 0, ff: 0, fp: 0, calls: 0 }; buckets.set(key, b); }
      if (which) b[which]++; else b.calls++;
    };
    for (const c of full.calls || []) {
      const date = c[1];
      if (period !== "all" && (!date || date.slice(0, 7) !== period)) continue;
      calls++;
      const bKey = !date ? null : period === "all" ? date.slice(0, 7) : `w${weekOf(Number(date.slice(8, 10)))}`;
      if (bKey) bump(bKey, null);
      const v = c[6] || [];
      for (let i = 0; i < v.length; i++) {
        const t = v[i];
        if (!t || t[2] === 1) continue; // transcript error excluded
        const a = t[0], m = t[1], p = P[i];
        let k = null;
        if (a === 1 && m === 1) k = "tp";
        else if (a === 2 && m === 2) k = "tf";
        else if (a === 2 && m === 1) k = "ff";
        else if (a === 1 && m === 2) k = "fp";
        else if (a === 3 && m === 3) p.tna++;
        else if ((a === 3 && (m === 1 || m === 2)) || (m === 3 && (a === 1 || a === 2))) p.fna++;
        if (k) { p[k]++; if (bKey) bump(bKey, k); }
      }
    }
    const T = P.reduce((s, p) => ({ tp: s.tp + p.tp, tf: s.tf + p.tf, ff: s.ff + p.ff, fp: s.fp + p.fp }), { tp: 0, tf: 0, ff: 0, fp: 0 });
    for (const p of P) {
      p.recall = pct(p.tp, p.tp + p.ff);
      p.spec = pct(p.tf, p.tf + p.fp);
      p.acc = pct(p.tp + p.tf, p.tp + p.tf + p.ff + p.fp);
      p.audits = p.tp + p.tf + p.ff + p.fp + p.tna + p.fna;
    }
    const bars = [...buckets.entries()]
      .sort((a, b) => (a[0] < b[0] ? -1 : 1))
      .map(([key, b]) => ({ key, calls: b.calls, acc: pct(b.tp + b.tf, b.tp + b.tf + b.ff + b.fp) }));
    return {
      calls,
      acc: pct(T.tp + T.tf, T.tp + T.tf + T.ff + T.fp),
      recall: pct(T.tp, T.tp + T.ff),
      spec: pct(T.tf, T.tf + T.fp),
      params: P,
      bars: period === "all" ? bars.slice(-8) : [0, 1, 2, 3].map(i => bars.find(b => b.key === `w${i}`) || { key: `w${i}`, calls: 0, acc: null })
    };
  }

  function recompute() {
    const full = S.full[S.segmentId];
    if (!full) return;
    S.view = compute(full, S.period);
    // Change against the previous month, in percentage points
    S.prev = null;
    if (S.period !== "all") {
      const months = (full.availableMonths || []).map(m => m.key);
      const i = months.indexOf(S.period);
      if (i > 0) S.prev = { label: labelMonth(months[i - 1]), view: compute(full, months[i - 1]) };
    }
    skeleton(false);
    renderOverview();
    renderParams();
  }

  async function loadSync() {
    try {
      const st = await (await api("/api/live-sheet/status")).json();
      const ok = (st.sheets || []).filter(s => s.status === "ok").length;
      const when = st.lastSuccessAt ? new Date(st.lastSuccessAt).toLocaleString("en-IN", { day: "numeric", month: "short", hour: "numeric", minute: "2-digit" }) : "not yet";
      $("sync-text").textContent = `${ok} of ${(st.sheets || []).length} sheets synced. Last successful sync: ${when}.`;
    } catch { $("sync-text").textContent = "Sync status unavailable."; }
  }

  // ---------------------------------------------------------------------------------------------
  // Rendering
  // ---------------------------------------------------------------------------------------------
  function labelMonth(key) { const [y, m] = key.split("-").map(Number); return `${MON[m - 1]} '${String(y).slice(-2)}`; }

  function skeleton(on) {
    for (const id of ["hero-acc", "recall-val", "spec-val"]) $(id).classList.toggle("skeleton", on);
  }

  function renderPeriods() {
    const months = (S.full[S.segmentId] && S.full[S.segmentId].availableMonths) || [];
    const items = [{ key: "all", label: "All time" }, ...months.slice().reverse().map(m => ({ key: m.key, label: m.label }))];
    $("periods").innerHTML = items.map(p => `<button class="period ${p.key === S.period ? "active" : ""}" data-period="${esc(p.key)}" aria-pressed="${p.key === S.period}">${esc(p.label)}</button>`).join("");
  }

  function status(value, target) {
    if (value === null) return { cls: "", pillCls: "pill", text: "" };
    return value >= target
      ? { cls: "good", pillCls: "pill pill-good", text: "On target" }
      : { cls: "bad", pillCls: "pill pill-bad", text: `Below ${Math.round(target)}%` };
  }

  function renderOverview() {
    const v = S.view;
    $("hero-acc").textContent = fmt2(v.acc);
    $("hero-sub").textContent = `${fmtInt(v.calls)} audited calls${S.period === "all" ? ", all time" : `, ${labelMonth(S.period)}`}`;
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

    $("trend-title").textContent = S.period === "all" ? "Monthly agreement" : "Weekly agreement";
    $("trend-sub").textContent = S.period === "all" ? "Last 8 months with audits" : `${labelMonth(S.period)}, weeks by day of month`;
    $("calls-count").textContent = `${fmtInt(v.calls)} calls`;
    const bars = v.bars;
    const vals = bars.map(b => b.acc).filter(x => x !== null);
    const lo = vals.length ? Math.max(0, Math.min(...vals) - 8) : 0;
    const best = vals.length ? Math.max(...vals) : null;
    const weekLabels = ["1-7", "8-14", "15-21", "22+"];
    $("trend-bars").innerHTML = bars.length ? bars.map(b => {
      const h = b.acc === null ? 4 : Math.max(6, ((b.acc - lo) / (100 - lo)) * 100);
      const label = S.period === "all" ? labelMonth(b.key).split(" ")[0] : weekLabels[Number(b.key.slice(1))];
      return `<div class="bar-col"><div class="bar ${b.acc !== null && b.acc === best ? "on" : ""}" style="height:${h.toFixed(1)}%" title="${esc(label)}: ${fmt(b.acc)}%">${b.acc !== null ? `<span class="bar-val">${fmt(b.acc)}</span>` : ""}</div><span class="bar-lab">${esc(label)}</span></div>`;
    }).join("") : `<p class="empty">No dated calls in this period</p>`;
    $("trend-bars").setAttribute("aria-label", bars.map(b => `${b.key}: ${fmt(b.acc)}%`).join(", "));

    // Needs attention: furthest below target with enough audits to judge
    const t = S.targets;
    const flags = [];
    for (const p of v.params) {
      if (p.recall !== null && p.tp + p.ff >= t.floorPass && p.recall < t.recall) flags.push({ p, metric: "Recall", value: p.recall, gap: t.recall - p.recall });
      if (p.spec !== null && p.tf + p.fp >= t.floorFail && p.spec < t.spec) flags.push({ p, metric: "Specificity", value: p.spec, gap: t.spec - p.spec });
    }
    flags.sort((a, b) => b.gap - a.gap);
    $("attention-list").innerHTML = flags.slice(0, 5).map(f => `
      <li><button class="row" data-param="${esc(f.p.name)}">
        <div class="row-main">
          <div class="row-title">${esc(f.p.name)}</div>
          <div class="row-sub">${f.metric} below ${f.metric === "Recall" ? t.recall : t.spec}% target</div>
          <div class="progress"><span class="bad" style="width:${Math.max(2, f.value).toFixed(1)}%"></span></div>
        </div>
        <div class="row-right"><div class="row-value">${fmt(f.value)}%</div><span class="pill pill-bad">${f.metric}</span></div>
      </button></li>`).join("") || `<li class="empty">Every parameter is on target for this period</li>`;
  }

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
          <div class="row-sub">Recall <b class="${rBad ? "bad-text" : ""}">${fmt(p.recall)}%</b> · Specificity <b>${fmt(p.spec)}%</b> · ${fmtInt(p.ff + p.fp)} mismatches</div>
          <div class="progress"><span class="${rBad || sBad ? "bad" : ""}" style="width:${Math.max(2, (S.sort === "spec" ? p.spec : p.recall) || 0).toFixed(1)}%"></span></div>
        </div>
        <svg viewBox="0 0 24 24" width="18" height="18" fill="none" stroke="currentColor" stroke-width="2" aria-hidden="true"><path d="M9 6l6 6-6 6"/></svg>
      </button></li>`;
    }).join("") || `<li class="empty">No parameters match</li>`;
  }

  function renderSegments() {
    $("segment-list").innerHTML = S.segments.map(s => `
      <li><button class="row ${s.id === S.segmentId ? "current" : ""}" data-segment="${esc(s.id)}">
        <div class="row-main">
          <div class="row-title">${esc(s.name)}</div>
          <div class="row-sub">${fmtInt(s.totalCalls)} calls · Recall ${fmt2(s.overallRecall)}% · Specificity ${fmt2(s.overallSpecificity)}%</div>
        </div>
        <div class="row-right"><div class="row-value">${fmt2(s.overallAccuracy)}%</div><div class="row-sub">agreement</div></div>
      </button></li>`).join("") || `<li class="empty">No segments with data yet</li>`;
  }

  // ---------------------------------------------------------------------------------------------
  // Bottom sheet
  // ---------------------------------------------------------------------------------------------
  let lastFocus = null;
  function openSheet(title, html) {
    lastFocus = document.activeElement;
    $("sheet-title").textContent = title;
    $("sheet-body").innerHTML = html;
    $("sheet").classList.remove("hidden");
    $("sheet-backdrop").classList.remove("hidden");
    $("sheet-close").focus();
  }
  function closeSheet() {
    $("sheet").classList.add("hidden");
    $("sheet-backdrop").classList.add("hidden");
    if (lastFocus) lastFocus.focus();
  }

  function paramSheet(name) {
    const p = S.view && S.view.params.find(x => x.name === name);
    if (!p) return;
    const t = S.targets;
    const cell = (label, v, target) => `<div class="kv-cell"><span>${label}</span><b>${fmt(v)}%</b>${target ? `<span class="pill ${v !== null && v < target ? "pill-bad" : "pill-good"}" style="margin-top:6px">${v !== null && v < target ? "Below" : "Meets"} ${Math.round(target)}% target</span>` : ""}</div>`;
    openSheet(name, `
      <div class="kv">
        ${cell("Recall", p.recall, t.recall)}
        ${cell("Specificity", p.spec, t.spec)}
        ${cell("Agreement", p.acc)}
        <div class="kv-cell"><span>Mismatches</span><b>${fmtInt(p.ff + p.fp)}</b></div>
      </div>
      <div class="detail-rows">
        ${[["True pass (both Pass)", p.tp], ["True fail (both Fail)", p.tf], ["False fail (Auto Fail, manual Pass)", p.ff], ["False pass (Auto Pass, manual Fail)", p.fp], ["True NA (both NA)", p.tna], ["False NA (one side NA)", p.fna], ["Audits counted", p.audits]]
          .map(([k, v]) => `<div class="detail-row"><span>${k}</span><span>${fmtInt(v)}</span></div>`).join("")}
      </div>
      <p class="footnote" style="margin-top:14px">${esc(S.segments.find(s => s.id === S.segmentId)?.name || "")} · ${S.period === "all" ? "All time" : labelMonth(S.period)} · transcript errors excluded</p>`);
  }

  function segmentSheet() {
    openSheet("Choose segment", `<ul class="list">${S.segments.map(s => `
      <li><button class="row" data-segment="${esc(s.id)}">
        <div class="row-main"><div class="row-title">${esc(s.name)}</div><div class="row-sub">${fmtInt(s.totalCalls)} calls</div></div>
        <div class="row-right"><div class="row-value">${fmt2(s.overallAccuracy)}%</div></div>
      </button></li>`).join("")}</ul>`);
  }

  // ---------------------------------------------------------------------------------------------
  // Navigation and events
  // ---------------------------------------------------------------------------------------------
  const TITLES = { overview: ["Overview", "Accuracy"], parameters: ["Parameters", "Where it differs"], segments: ["Segments", "All segments"], more: ["More", "Settings"] };
  function goTab(tab) {
    S.tab = tab;
    for (const t of Object.keys(TITLES)) $(`tab-${t}`).classList.toggle("hidden", t !== tab);
    document.querySelectorAll(".tab-btn").forEach(b => {
      const on = b.dataset.tab === tab;
      b.classList.toggle("active", on);
      if (on) b.setAttribute("aria-current", "page"); else b.removeAttribute("aria-current");
    });
    $("top-eyebrow").textContent = TITLES[tab][0];
    $("top-title").textContent = TITLES[tab][1];
    $("periods").classList.toggle("hidden", tab === "segments" || tab === "more");
    window.scrollTo({ top: 0 });
  }

  document.addEventListener("click", e => {
    const el = e.target.closest("[data-tab],[data-goto],[data-period],[data-param],[data-segment],[data-sort]");
    if (!el) return;
    if (el.dataset.tab) goTab(el.dataset.tab);
    else if (el.dataset.goto) goTab(el.dataset.goto);
    else if (el.dataset.period) { S.period = el.dataset.period; renderPeriods(); recompute(); }
    else if (el.dataset.param) paramSheet(el.dataset.param);
    else if (el.dataset.segment) { closeSheet(); selectSegment(el.dataset.segment); if (S.tab === "segments") goTab("overview"); }
    else if (el.dataset.sort) {
      S.sort = el.dataset.sort;
      document.querySelectorAll(".seg-btn").forEach(b => { const on = b === el; b.classList.toggle("active", on); b.setAttribute("aria-selected", String(on)); });
      renderParams();
    }
  });
  $("btn-segment").addEventListener("click", segmentSheet);
  $("sheet-close").addEventListener("click", closeSheet);
  $("sheet-backdrop").addEventListener("click", closeSheet);
  document.addEventListener("keydown", e => { if (e.key === "Escape") closeSheet(); });
  $("param-search").addEventListener("input", renderParams);
  $("btn-logout").addEventListener("click", async () => {
    await fetch("/api/auth/logout", { method: "POST", credentials: "same-origin" }).catch(() => {});
    S.full = {};
    showLogin("You are signed out.");
  });

  // Start: reuse the existing session if there is one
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
