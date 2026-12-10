// Applify CRM Quality Intelligence - Client App (Ultra-Fast Reactive Engine)
let state = {
  segments: [],
  currentSegment: "o1-male",
  currentView: "dashboard",
  segmentCache: {}, // In-memory cache: { [segmentId]: fullData }
  filters: {
    activePreset: "all",
    startDate: "",
    endDate: "",
    auditor: "all",
    search: "",
    excludeTranscriptErrors: true,
    includeNA: false,
    onlyDiscrepancies: false,
    parameter: null,
    page: 1,
    pageSize: 25
  },
  data: null,
  currentModalCall: null,
  uploadedFilePath: null,
  charts: {
    stackedParams: null,
    areaTrend: null,
    genderConcentric: null
  },
  pipeline: {
    currentSubTab: "status",
    data: null,
    config: null,
    failureFilter: "All",
    searchQuery: ""
  },
  lastSyncedAt: null,
  isAutoSyncing: false,
  verticalViewMode: "table",
  verticalColSort: { key: null, dir: 1 }
};


// ---------------------------------------------------------------------------
// Safety helpers: every value that comes from a sheet or the server is escaped
// before it is put into HTML. jsArg() is for values passed into inline handlers.
// ---------------------------------------------------------------------------
function esc(v) {
  return String(v === undefined || v === null ? "" : v)
    .replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;").replace(/'/g, "&#39;");
}
function jsArg(v) {
  return esc(JSON.stringify(String(v === undefined || v === null ? "" : v)));
}

// ---------------------------------------------------------------------------
// API access. The login session is an HttpOnly cookie set by the server: this script never
// sees, stores or sends any password or token itself, and nothing secret goes in a URL.
// ---------------------------------------------------------------------------
async function api(url, options = {}) {
  const opts = { credentials: "same-origin", ...options };
  if (opts.body && !(opts.body instanceof FormData)) opts.headers = { "Content-Type": "application/json", ...(opts.headers || {}) };
  const res = await fetch(url, opts);
  if (res.status === 401 && !url.startsWith("/api/auth/")) showLogin("Your session has ended. Please log in again.");
  if (res.status === 403) {
    try { const b = await res.clone().json(); showToast(b.error || "Not allowed"); } catch (e) { showToast("Not allowed"); }
  }
  return res;
}
function apiWrite(url, options = {}) {
  return api(url, { method: "POST", ...options });
}

function showLogin(message) {
  const overlay = document.getElementById("login-overlay");
  if (!overlay) return;
  const msg = document.getElementById("login-message");
  if (msg) msg.innerText = message || "";
  overlay.classList.remove("hidden");
  const input = document.getElementById("login-password");
  if (input) { input.value = ""; setTimeout(() => input.focus(), 50); }
}

async function submitLogin(event) {
  if (event) event.preventDefault();
  const input = document.getElementById("login-password");
  const msg = document.getElementById("login-message");
  const btn = document.getElementById("login-submit");
  const password = input ? input.value : "";
  if (input) input.value = ""; // do not keep the password in the page
  if (!password) return false;
  if (btn) btn.disabled = true;
  try {
    const res = await fetch("/api/auth/login", { method: "POST", credentials: "same-origin", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ password }) });
    const body = await res.json().catch(() => ({}));
    if (!res.ok) {
      if (msg) msg.innerText = body.error || "Login failed";
      return false;
    }
    document.getElementById("login-overlay").classList.add("hidden");
    applyRole(body.role);
    if (!state.started) await startApp();
    else { state.segmentCache = {}; await loadSegments(); await loadSegmentFull(state.currentSegment); }
  } catch (e) {
    if (msg) msg.innerText = "Could not reach the server";
  } finally {
    if (btn) btn.disabled = false;
  }
  return false;
}

async function logout() {
  try { await fetch("/api/auth/logout", { method: "POST", credentials: "same-origin" }); } catch (e) {}
  state.segmentCache = {};
  state.segments = [];
  window.location.reload();
}

function applyRole(role) {
  state.role = role;
  document.body.dataset.role = role || "";
  const isAdm = role === "admin";
  document.querySelectorAll(".admin-only").forEach(el => el.classList.toggle("hidden", !isAdm));
  const qaBtn = document.getElementById("btn-qa-mapping");
  if (qaBtn) qaBtn.classList.toggle("hidden", !isAdm);
  const vrBtn = document.getElementById("btn-vertical-send-report");
  if (vrBtn) vrBtn.classList.toggle("hidden", !isAdm);
  const legend = document.getElementById("vertical-table-legend");
  if (legend) {
    legend.innerHTML = `Click any column header to sort. Split bar: <span class="text-emerald-700 font-semibold">True Match (TP + TF)</span> · <span class="text-amber-700 font-semibold">False Fail (FF)</span> · <span class="text-rose-700 font-semibold">False Pass (FP)</span> · <span class="text-slate-600 font-semibold">N/A (T.NA + F.NA)</span>.${isAdm ? " Click Mismatches to inspect calls in Call Explorer." : ""}`;
  }
  const label = document.getElementById("user-role-label");
  if (label) label.innerText = isAdm ? "Admin" : "Viewer";
}

let searchDebounceTimer = null;

// Initialize app on DOM ready: nothing is loaded until the session is confirmed
document.addEventListener("DOMContentLoaded", async () => {
  if (window.lucide) window.lucide.createIcons();
  try { localStorage.removeItem("crm_segments_cache"); } catch (e) {} // old versions cached audit data on disk
  const me = await fetch("/api/auth/me", { credentials: "same-origin" }).catch(() => null);
  if (!me || !me.ok) return showLogin("");
  applyRole((await me.json()).role);
  await startApp();
});

async function startApp() {
  state.started = true;

  // Support URL search params (e.g. ?segment=o3-male&month=2026-11)
  const urlParams = new URLSearchParams(window.location.search);
  const paramSeg = urlParams.get("segment");
  if (paramSeg && state.segments.some(s => s.id === paramSeg)) {
    state.currentSegment = paramSeg;
  }

  // 2. Fetch live metadata and status in parallel without blocking
  await Promise.all([
    checkLiveSheetStatus(),
    loadSegments()
  ]);

  renderSegmentPills();
  renderSidebarSegments();

  const activeSeg = state.segments.find(s => s.id === state.currentSegment);
  if (activeSeg) {
    renderInitialKPIs(activeSeg);
    const sheetBadge = document.getElementById("active-segment-sheet-badge");
    const sheetText = document.getElementById("active-segment-sheet-text");
    if (sheetBadge) {
      const showSheetBadge = ["dashboard", "vertical", "calls", "auditors", "pipeline"].includes(state.currentView);
      if (activeSeg.sheetUrl && showSheetBadge) {
        sheetBadge.href = activeSeg.sheetUrl;
        sheetBadge.classList.remove("hidden");
        if (sheetText) sheetText.innerText = `${activeSeg.name} Sheet`;
      } else {
        sheetBadge.classList.add("hidden");
      }
    }
  }

  await loadSegmentFull(state.currentSegment);

  const paramMonth = urlParams.get("month") || urlParams.get("preset");
  if (paramMonth) {
    const fullData = state.segmentCache[state.currentSegment];
    const matchM = fullData && fullData.availableMonths && fullData.availableMonths.find(m => m.key === paramMonth);
    if (matchM) {
      setDatePreset(matchM.key, matchM.startDate, matchM.endDate);
    }
  }

  // Handle URL hash view if present (viewers are locked to Accuracy Vertical)
  if (state.role !== "admin") {
    switchView("vertical");
  } else if (window.location.hash) {
    const view = window.location.hash.replace("#", "").toLowerCase();
    if (["dashboard", "vertical", "calls", "auditors", "pipeline", "dumps", "review"].includes(view)) {
      switchView(view);
    }
  }

  // Poll the server for new syncs
  startAutoSyncPolling();
}

// Background Auto-sync polling: Checks for new Google Sheet syncs every 60 seconds
function startAutoSyncPolling() {
  setInterval(async () => {
    if (state.isAutoSyncing || document.visibilityState === "hidden") return;
    try {
      const status = await checkLiveSheetStatus();
      if (!status) return;
      const versionChanged = typeof status.dataVersion === "number" && state.lastDataVersion !== undefined && status.dataVersion !== state.lastDataVersion;
      const syncChanged = status.lastSuccessAt && status.lastSuccessAt !== state.lastSyncedAt;

      if (versionChanged || syncChanged) {
        console.log("[AutoSync] New sync detected on server:", status.lastSuccessAt, "v" + status.dataVersion);
        state.isAutoSyncing = true;
        state.lastSyncedAt = status.lastSuccessAt;
        if (typeof status.dataVersion === "number") state.lastDataVersion = status.dataVersion;

        if (versionChanged) {
          state.segmentCache = {};
          await loadSegments();
          await loadSegmentFull(state.currentSegment);
          if (state.role === "admin" && state.currentView === "pipeline") {
            await loadPipelineData(state.currentSegment);
          }
          showToast("✓ Auto-synced with recent Google Sheets data");
        }
      }
    } catch (e) {
      console.debug("[AutoSync] Poll check skipped:", e.message);
    } finally {
      state.isAutoSyncing = false;
    }
  }, 60 * 1000);
}

// Load all segments metadata from API
async function loadSegments() {
  try {
    const res = await api("/api/segments");
    if (!res.ok) return;
    const segments = await res.json();
    state.segments = segments;


    renderSegmentPills();
    renderSidebarSegments();

    // Instantly display preliminary KPIs from metadata so screen is never blank or showing '--'
    const curSeg = state.segments.find(s => s.id === state.currentSegment);
    if (curSeg && (!state.data || !state.data.metrics)) {
      renderInitialKPIs(curSeg);
    }
  } catch (e) {
    console.error("Failed to load segments:", e);
  }
}

function renderInitialKPIs(seg) {
  if (!seg) return;
  const kCalls = document.getElementById("kpi-total-calls");
  if (kCalls && seg.totalCalls) kCalls.innerText = seg.totalCalls.toLocaleString();
  const kAcc = document.getElementById("kpi-accuracy");
  if (kAcc && seg.overallAccuracy) kAcc.innerText = `${seg.overallAccuracy}%`;
  const kRec = document.getElementById("kpi-recall");
  if (kRec && seg.overallRecall) kRec.innerText = `${seg.overallRecall}%`;
  const kSpec = document.getElementById("kpi-spec");
  if (kSpec && seg.overallSpecificity) kSpec.innerText = `${seg.overallSpecificity}%`;
  const badgeText = document.getElementById("active-segment-badge-text");
  if (badgeText && seg.name) badgeText.innerText = seg.name;
}

// Render horizontal segment selector pills
function renderSegmentPills() {
  const container = document.getElementById("segment-pills-container");
  if (!container) return;

  container.innerHTML = state.segments.map(s => {
    const isActive = s.id === state.currentSegment;
    return `
      <button 
        onclick="switchSegment(${jsArg(s.id)})"
        class="segment-pill px-3 py-1.5 rounded-lg text-xs font-bold transition flex items-center gap-1.5 shrink-0 ${
          isActive 
            ? 'active bg-[#0F172A] text-white shadow-xs' 
            : 'bg-white border border-[#EAECF0] hover:bg-slate-50 text-slate-700'
        }"
      >
        <span>${esc(s.name)}</span>
        <span class="px-1.5 py-0.2 rounded text-[11px] ${
          isActive ? 'bg-white/20 text-white' : 'bg-slate-100 text-slate-500'
        }">
          ${s.totalCalls}
        </span>
      </button>
    `;
  }).join("");
}

// Render sidebar segments list
function renderSidebarSegments() {
  const container = document.getElementById("sidebar-segments");
  if (!container) return;

  container.innerHTML = state.segments.map(s => {
    const isActive = s.id === state.currentSegment;
    return `
      <button 
        onclick="switchSegment(${jsArg(s.id)})"
        class="w-full text-left px-2.5 py-1.5 rounded-lg text-xs font-medium flex items-center justify-between transition ${
          isActive ? 'bg-[#E8F1F8] text-[#0F172A] font-bold' : 'text-slate-600 hover:bg-slate-50'
        }"
      >
        <span class="truncate">${esc(s.name)}</span>
        <span class="text-[11px] font-semibold ${isActive ? 'text-[#0F172A]' : 'text-slate-400'}">${s.overallAccuracy}%</span>
      </button>
    `;
  }).join("");
}

// Switch current segment
async function switchSegment(segmentId) {
  state.currentSegment = segmentId;
  state.filters.page = 1;
  state.filters.parameter = null;
  state.filters.search = "";
  state.filters.activePreset = "all";
  state.filters.startDate = "";
  state.filters.endDate = "";
  state.filters.auditor = "all";

  const searchInput = document.getElementById("global-search");
  if (searchInput) searchInput.value = "";
  const startInput = document.getElementById("filter-start-date");
  if (startInput) startInput.value = "";
  const endInput = document.getElementById("filter-end-date");
  if (endInput) endInput.value = "";

  renderSegmentPills();
  renderSidebarSegments();

  const seg = state.segments.find(s => s.id === segmentId);
  if (seg) {
    const badgeText = document.getElementById("active-segment-badge-text");
    if (badgeText) badgeText.innerText = seg.name;
    const sheetBadge = document.getElementById("active-segment-sheet-badge");
    const sheetText = document.getElementById("active-segment-sheet-text");
    if (sheetBadge) {
      const showSheetBadge = ["dashboard", "vertical", "calls", "auditors", "pipeline"].includes(state.currentView);
      if (seg.sheetUrl && showSheetBadge) {
        sheetBadge.href = seg.sheetUrl;
        sheetBadge.classList.remove("hidden");
        if (sheetText) sheetText.innerText = `${seg.name} Sheet`;
      } else {
        sheetBadge.classList.add("hidden");
      }
    }
  }

  await loadSegmentFull(segmentId);
  if (state.currentView === "pipeline") {
    await loadPipelineData(segmentId);
  }
}

// Fetch full compact segment dataset and store in client cache
async function loadSegmentFull(segmentId) {
  try {
    if (!state.segmentCache[segmentId]) {
      const res = await api(`/api/segment/${encodeURIComponent(segmentId)}/full`);
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      const fullData = await res.json();
      state.segmentCache[segmentId] = fullData;
    }

    const fullData = state.segmentCache[segmentId];
    renderDatePresets(fullData.availableMonths, fullData.calls.length);
    updateAuditorDropdown(fullData.auditors);
    applyFiltersAndCompute();
  } catch (e) {
    console.error("Error loading segment data:", e);
    showToast(`Notice: Using cached segment data (${e.message})`);
  }
}

// Render dynamic month presets based on months present in active segment
function renderDatePresets(availableMonths, totalCalls) {
  const container = document.getElementById("date-presets-container");
  if (!container) return;

  let html = `
    <button 
      onclick="setDatePreset('all')" 
      id="btn-date-all" 
      class="date-preset-btn px-2.5 py-1 rounded-md text-xs font-bold transition ${
        state.filters.activePreset === 'all' 
          ? 'bg-white text-[#0F172A] shadow-xs' 
          : 'text-slate-600 hover:text-slate-900'
      }"
    >
      All Time (${totalCalls})
    </button>
  `;

  if (Array.isArray(availableMonths)) {
    for (const m of availableMonths) {
      const isActive = state.filters.activePreset === m.key;
      html += `
        <button 
          onclick="setDatePreset(${jsArg(m.key)}, ${jsArg(m.startDate)}, ${jsArg(m.endDate)})" 
          id="btn-date-${esc(m.key)}" 
          class="date-preset-btn px-2.5 py-1 rounded-md text-xs font-bold transition ${
            isActive 
              ? 'bg-white text-[#0F172A] shadow-xs' 
              : 'text-slate-600 hover:text-slate-900'
          }"
        >
          ${esc(m.label)} (${m.count})
        </button>
      `;
    }
  }

  container.innerHTML = html;
}

// Set Date Preset (Instant 0ms in-memory update)
function setDatePreset(presetKey, startDate = "", endDate = "") {
  state.filters.activePreset = presetKey;
  state.filters.startDate = startDate;
  state.filters.endDate = endDate;
  state.filters.page = 1;

  // Update button active states
  document.querySelectorAll(".date-preset-btn").forEach(b => {
    b.classList.remove("bg-white", "text-[#0F172A]", "shadow-xs");
    b.classList.add("text-slate-600");
  });
  const activeBtn = document.getElementById(`btn-date-${presetKey}`);
  if (activeBtn) {
    activeBtn.classList.remove("text-slate-600");
    activeBtn.classList.add("bg-white", "text-[#0F172A]", "shadow-xs");
  }

  // Update date input fields
  const startInput = document.getElementById("filter-start-date");
  const endInput = document.getElementById("filter-end-date");
  if (startInput) startInput.value = startDate;
  if (endInput) endInput.value = endDate;

  applyFiltersAndCompute();
}

// Handle Custom Date Input Change (Instant 0ms in-memory update)
function handleDateChange() {
  const startVal = document.getElementById("filter-start-date").value;
  const endVal = document.getElementById("filter-end-date").value;
  
  state.filters.activePreset = "custom";
  state.filters.startDate = startVal;
  state.filters.endDate = endVal;
  state.filters.page = 1;

  document.querySelectorAll(".date-preset-btn").forEach(b => {
    b.classList.remove("bg-white", "text-[#0F172A]", "shadow-sm", "font-bold");
    b.classList.add("text-slate-600");
  });

  applyFiltersAndCompute();
}

// Handle Search Input (Instant with 20ms debounce)
function handleSearch(val) {
  clearTimeout(searchDebounceTimer);
  searchDebounceTimer = setTimeout(() => {
    state.filters.search = val.trim();
    state.filters.page = 1;
    applyFiltersAndCompute();
  }, 20);
}

// Handle Auditor Dropdown Change (Instant 0ms in-memory update)
function handleAuditorChange() {
  const select = document.getElementById("filter-auditor");
  state.filters.auditor = select ? select.value : "all";
  state.filters.page = 1;
  applyFiltersAndCompute();
}

// Handle Transcript Errors Toggle (Instant 0ms in-memory update)
function handleTranscriptToggle() {
  const toggle = document.getElementById("toggle-transcript-errors");
  const rightToggle = document.getElementById("right-toggle-errors");
  const val = toggle ? toggle.checked : true;
  state.filters.excludeTranscriptErrors = val;
  if (rightToggle) rightToggle.checked = val;
  applyFiltersAndCompute();
}

// Handle Discrepancies Only Toggle (Instant 0ms in-memory update)
function handleDiscrepancyToggle() {
  const toggle = document.getElementById("toggle-only-discrepancies");
  const rightToggle = document.getElementById("right-toggle-disc");
  const val = toggle ? toggle.checked : false;
  state.filters.onlyDiscrepancies = val;
  if (rightToggle) rightToggle.checked = val;
  state.filters.page = 1;
  applyFiltersAndCompute();
}

// Handle N/A in Formula Toggle (Instant 0ms in-memory update)
function handleNAToggle() {
  const toggle = document.getElementById("toggle-include-na");
  state.filters.includeNA = toggle ? toggle.checked : false;
  applyFiltersAndCompute();
}

// Reset All Filters (Instant 0ms in-memory update)
function resetFilters() {
  state.filters = {
    activePreset: "all",
    startDate: "",
    endDate: "",
    auditor: "all",
    search: "",
    excludeTranscriptErrors: true,
    includeNA: false,
    onlyDiscrepancies: false,
    parameter: null,
    page: 1,
    pageSize: 25
  };

  const searchInput = document.getElementById("global-search");
  if (searchInput) searchInput.value = "";
  const filterAuditor = document.getElementById("filter-auditor");
  if (filterAuditor) filterAuditor.value = "all";
  const startInput = document.getElementById("filter-start-date");
  if (startInput) startInput.value = "";
  const endInput = document.getElementById("filter-end-date");
  if (endInput) endInput.value = "";
  const toggleErr = document.getElementById("toggle-transcript-errors");
  if (toggleErr) toggleErr.checked = true;
  const toggleDisc = document.getElementById("toggle-only-discrepancies");
  if (toggleDisc) toggleDisc.checked = false;
  const toggleNA = document.getElementById("toggle-include-na");
  if (toggleNA) toggleNA.checked = false;

  setDatePreset("all");
}

// Pagination: Change Page
function changePage(delta) {
  state.filters.page = Math.max(1, state.filters.page + delta);
  applyFiltersAndCompute();
}

// ============================================================================
// ULTRA-FAST IN-MEMORY COMPUTATION ENGINE (< 1ms Execution Time)
// ============================================================================
function applyFiltersAndCompute() {
  const full = state.segmentCache[state.currentSegment];
  if (!full) return;

  const f = state.filters;
  const calls = full.calls; // [ id, date, auditor, aht, mismatchCount, hasError, pArr ]
  const parameters = full.parameters; // [ { id, name }, ... ]
  const paramCount = parameters.length;

  const searchTerm = f.search.toLowerCase();
  const auditorFilter = f.auditor.toLowerCase();
  const startDate = f.startDate;
  const endDate = f.endDate;
  const excludeErrors = f.excludeTranscriptErrors;
  const includeNA = f.includeNA;
  const onlyDisc = f.onlyDiscrepancies;
  const specificParamName = f.parameter;
  let specificParamIndex = -1;
  if (specificParamName) {
    specificParamIndex = parameters.findIndex(p => p.name === specificParamName);
  }

  // 1. Filter calls array
  const filteredCalls = [];
  const auditorMap = new Map();
  const dateMap = new Map();
  let transcriptErrorsCount = 0;

  for (let i = 0; i < calls.length; i++) {
    const c = calls[i];
    const cId = c[0];
    const cDate = c[1];
    const cAuditor = c[2];
    const cMismatch = c[4];
    const cHasError = c[5] === 1;

    // Date range filter
    if (startDate || endDate) {
      if (!cDate) continue;
      if (startDate && cDate < startDate) continue;
      if (endDate && cDate > endDate) continue;
    }

    // Auditor filter
    if (auditorFilter !== "all" && !cAuditor.toLowerCase().includes(auditorFilter)) continue;

    // Search filter (Call ID or Auditor)
    if (searchTerm) {
      if (!cId.toLowerCase().includes(searchTerm) && !cAuditor.toLowerCase().includes(searchTerm)) {
        continue;
      }
    }

    // Only discrepancies filter
    if (onlyDisc && cMismatch === 0) continue;

    // Specific parameter mismatch filter
    if (specificParamIndex >= 0) {
      const pTuple = c[6][specificParamIndex];
      // pTuple: [ autoCode, manualCode, errorFlag ]
      // mismatch if autoCode !== manualCode
      if (!pTuple || pTuple[0] === pTuple[1]) continue;
    }

    filteredCalls.push(c);
    if (cHasError) transcriptErrorsCount++;

    // Auditor statistics
    if (!auditorMap.has(cAuditor)) {
      auditorMap.set(cAuditor, { 
        auditor: cAuditor, 
        totalCalls: 0, 
        disagreements: 0, 
        errors: 0,
        tp: 0,
        tf: 0,
        ff: 0,
        fp: 0,
        tna: 0,
        fna: 0
      });
    }
    const aStat = auditorMap.get(cAuditor);
    aStat.totalCalls++;
    aStat.disagreements += cMismatch;
    if (cHasError) aStat.errors++;

    // Accumulate confusion matrix for this call's auditor
    if (c[6] && c[6].length > 0) {
      for (let pIdx = 0; pIdx < c[6].length; pIdx++) {
        const pTuple = c[6][pIdx];
        if (!pTuple) continue;
        const auto = pTuple[0];
        const manual = pTuple[1];
        const isErr = pTuple[2] === 1;

        if (isErr && excludeErrors) continue;

        if (auto === 1 && manual === 1) aStat.tp++;
        else if (auto === 2 && manual === 2) aStat.tf++;
        else if (auto === 2 && manual === 1) aStat.ff++;
        else if (auto === 1 && manual === 2) aStat.fp++;
        else if (auto === 3 && manual === 3) aStat.tna++;
        else if ((auto === 3 && (manual === 1 || manual === 2)) || (manual === 3 && (auto === 1 || auto === 2))) aStat.fna++;
      }
    }

    // Date trend statistics
    if (cDate) {
      if (!dateMap.has(cDate)) {
        dateMap.set(cDate, { date: cDate, calls: 0, mismatches: 0 });
      }
      const dStat = dateMap.get(cDate);
      dStat.calls++;
      dStat.mismatches += cMismatch;
    }
  }

  // 2. Compute confusion matrix and accuracy metrics for all parameters
  // code: 1 = pass, 2 = fail, 3 = na, 0 = null
  let totalTP = 0, totalTF = 0, totalFF = 0, totalFP = 0, totalTNA = 0, totalFNA = 0;
  const paramResults = [];

  for (let pIdx = 0; pIdx < paramCount; pIdx++) {
    const pName = parameters[pIdx].name;
    let tp = 0, tf = 0, ff = 0, fp = 0, tna = 0, fna = 0;
    let errorCount = 0;

    for (let cIdx = 0; cIdx < filteredCalls.length; cIdx++) {
      const pTuple = filteredCalls[cIdx][6][pIdx];
      if (!pTuple) continue;

      const auto = pTuple[0];
      const manual = pTuple[1];
      const isErr = pTuple[2] === 1;

      if (isErr) {
        errorCount++;
        if (excludeErrors) continue; // Exclude flagged error from metric calculation
      }

      if (auto === 1 && manual === 1) tp++;
      else if (auto === 2 && manual === 2) tf++;
      else if (auto === 2 && manual === 1) ff++;
      else if (auto === 1 && manual === 2) fp++;
      else if (auto === 3 && manual === 3) tna++;
      else if ((auto === 3 && (manual === 1 || manual === 2)) || (manual === 3 && (auto === 1 || auto === 2))) fna++;
    }

    const totalDenom = includeNA ? (tp + tf + ff + fp + tna) : (tp + tf + ff + fp);
    const totalNum = includeNA ? (tp + tf + tna) : (tp + tf);
    const accuracy = totalDenom > 0 ? totalNum / totalDenom : 0;
    
    const recallDenom = tp + ff;
    const recall = recallDenom > 0 ? tp / recallDenom : null;

    const specDenom = tf + fp;
    const specificity = specDenom > 0 ? tf / specDenom : null;

    const naccDenom = tna + fna;
    const nacc = naccDenom > 0 ? tna / naccDenom : null;

    totalTP += tp;
    totalTF += tf;
    totalFF += ff;
    totalFP += fp;
    totalTNA += tna;
    totalFNA += fna;

    paramResults.push({
      name: pName,
      accuracy: +(accuracy * 100).toFixed(2),
      recall: recall !== null ? +(recall * 100).toFixed(2) : null,
      specificity: specificity !== null ? +(specificity * 100).toFixed(2) : null,
      nacc: nacc !== null ? +(nacc * 100).toFixed(2) : null,
      truePass: tp,
      trueFail: tf,
      falseFail: ff,
      falsePass: fp,
      trueNA: tna,
      falseNA: fna,
      totalEvaluated: totalDenom,
      disagreements: ff + fp,
      transcriptErrors: errorCount,
      status: accuracy >= 0.9 ? "excellent" : accuracy >= 0.8 ? "warning" : "critical"
    });
  }

  // 3. Overall KPI Metrics
  const overallDenom = includeNA ? (totalTP + totalTF + totalFF + totalFP + totalTNA) : (totalTP + totalTF + totalFF + totalFP);
  const overallNum = includeNA ? (totalTP + totalTF + totalTNA) : (totalTP + totalTF);
  const overallAcc = overallDenom > 0 ? +( (overallNum / overallDenom) * 100 ).toFixed(2) : 0;
  const overallRecall = (totalTP + totalFF) > 0 ? +( (totalTP / (totalTP + totalFF)) * 100 ).toFixed(2) : 0;
  const overallSpec = (totalTF + totalFP) > 0 ? +( (totalTF / (totalTF + totalFP)) * 100 ).toFixed(2) : 0;
  const totalDisagreements = totalFF + totalFP;

  // 4. Auditor Breakdown
  const auditorBreakdown = Array.from(auditorMap.values()).map(a => {
    const totalEval = a.tp + a.tf + a.ff + a.fp;
    const accDenom = includeNA ? (totalEval + a.tna) : totalEval;
    const accNum = includeNA ? (a.tp + a.tf + a.tna) : (a.tp + a.tf);
    const accuracyRate = accDenom > 0 ? +((accNum / accDenom) * 100).toFixed(1) : 100;

    const recDenom = a.tp + a.ff;
    const recallRate = recDenom > 0 ? +((a.tp / recDenom) * 100).toFixed(1) : null;

    const specDenom = a.tf + a.fp;
    const specificityRate = specDenom > 0 ? +((a.tf / specDenom) * 100).toFixed(1) : null;

    return {
      ...a,
      accuracyRate,
      recallRate,
      specificityRate
    };
  }).sort((a, b) => b.totalCalls - a.totalCalls);

  // 5. Date Trend Breakdown
  const dateTrend = Array.from(dateMap.values())
    .sort((a, b) => a.date.localeCompare(b.date))
    .map(d => ({
      date: d.date,
      calls: d.calls,
      accuracy: +(Math.max(0, 100 - (d.mismatches / (d.calls * paramCount || 1)) * 100)).toFixed(1)
    }));

  // 6. Pagination
  const pg = Math.max(1, f.page);
  const pSize = Math.max(1, f.pageSize);
  const totalItems = filteredCalls.length;
  const totalPages = Math.ceil(totalItems / pSize) || 1;
  const paginatedCalls = filteredCalls.slice((pg - 1) * pSize, pg * pSize).map(c => ({
    id: c[0],
    date: c[1],
    auditor: c[2],
    aht: c[3],
    mismatchCount: c[4],
    hasTranscriptError: c[5] === 1,
    reasoning: ""
  }));

  const computedData = {
    segment: full.segment,
    allAuditors: full.auditors,
    summary: {
      filteredCallsCount: filteredCalls.length,
      totalDisagreements,
      transcriptErrorsCount,
      accuracy: overallAcc,
      recall: overallRecall,
      specificity: overallSpec,
      excludeTranscriptErrors: excludeErrors,
      includeNA: includeNA
    },
    confusionMatrix: {
      truePass: totalTP,
      trueFail: totalTF,
      falseFail: totalFF,
      falsePass: totalFP,
      trueNA: totalTNA,
      falseNA: totalFNA
    },
    verticalAccuracy: paramResults,
    auditorBreakdown,
    dateTrend,
    callsPagination: {
      page: pg,
      pageSize: pSize,
      totalPages,
      totalItems,
      items: paginatedCalls
    }
  };

  state.data = computedData;
  updateUIWithData(computedData);
}

// Update UI elements with computed data
function updateUIWithData(data) {
  const errCount = data.summary.transcriptErrorsCount || 0;
  const badgeErrors = document.getElementById("badge-errors-excluded");
  if (badgeErrors) {
    badgeErrors.innerText = `${errCount} Excluded`;
    badgeErrors.className = data.summary.excludeTranscriptErrors
      ? "px-1.5 py-0.2 rounded text-[11px] bg-slate-200 text-slate-800 font-bold"
      : "px-1.5 py-0.2 rounded text-[11px] bg-slate-100 text-slate-400 font-medium line-through";
  }

  const statusCounts = document.getElementById("status-counts");
  if (statusCounts) {
    statusCounts.innerText = `Showing ${data.summary.filteredCallsCount.toLocaleString()} of ${data.segment.totalCalls.toLocaleString()} calls`;
  }

  // Render KPIs
  renderKPIs(data.summary);

  // Render Auditor Mini Table on Dashboard
  renderAuditorMiniTable(data.auditorBreakdown);

  // Render Daily Area Trend Chart
  renderCharts(data);

  // Render Vertical Accuracy preview & full view
  renderVerticalAccuracy();

  // Render Calls Table
  renderCallsTable(data.callsPagination);

  // Render Auditor Hub
  renderAuditorHub(data.auditorBreakdown);

  // Re-run Lucide icons
  if (window.lucide) window.lucide.createIcons();
}

function updateAuditorDropdown(auditors) {
  const select = document.getElementById("filter-auditor");
  if (!select || !Array.isArray(auditors)) return;

  const currentVal = state.filters.auditor;
  const options = ['<option value="all">All Auditors</option>'];

  for (const aud of auditors) {
    options.push(`<option value="${esc(aud)}" ${aud === currentVal ? "selected" : ""}>${esc(aud)}</option>`);
  }
  select.innerHTML = options.join("");
}

function renderKPIs(summary) {
  const acc = summary.accuracy || 0;
  const recall = summary.recall !== null && summary.recall !== undefined ? summary.recall : null;
  const spec = summary.specificity !== null && summary.specificity !== undefined ? summary.specificity : null;

  const kCalls = document.getElementById("kpi-total-calls");
  if (kCalls) kCalls.innerText = summary.filteredCallsCount.toLocaleString();

  const kAcc = document.getElementById("kpi-accuracy");
  if (kAcc) kAcc.innerText = `${acc}%`;

  const kRec = document.getElementById("kpi-recall");
  if (kRec) kRec.innerText = recall !== null ? `${recall}%` : "N/A";

  const kSpec = document.getElementById("kpi-spec");
  if (kSpec) kSpec.innerText = spec !== null ? `${spec}%` : "N/A";

  const kDis = document.getElementById("kpi-disagreements");
  if (kDis) kDis.innerText = summary.totalDisagreements.toLocaleString();
}

function renderAuditorMiniTable(auditors) {
  const tbody = document.getElementById("dashboard-auditors-tbody");
  if (!tbody) return;

  if (!auditors || auditors.length === 0) {
    tbody.innerHTML = `<tr><td colspan="6" class="py-4 text-center text-slate-400 text-xs">No auditor data available</td></tr>`;
    return;
  }

  tbody.innerHTML = auditors.slice(0, 5).map(a => {
    const initials = a.auditor.split(" ").map(w => w[0]).join("").substring(0, 2).toUpperCase() || "QA";
    return `
      <tr class="hover:bg-slate-50 transition cursor-pointer" onclick="filterByAuditor(${jsArg(a.auditor)})" title="Filter by ${esc(a.auditor)}">
        <td class="py-2 pr-1.5 flex items-center gap-1.5">
          <div class="w-5 h-5 rounded-md bg-slate-100 border border-slate-200 text-slate-700 font-bold text-[11px] flex items-center justify-center shrink-0">
            ${esc(initials)}
          </div>
          <span class="font-bold text-xs text-slate-900 truncate max-w-[90px]">${esc(a.auditor)}</span>
        </td>
        <td class="py-2 px-1 text-right font-medium text-slate-600 text-xs tabular-nums whitespace-nowrap">${a.totalCalls}</td>
        <td class="py-2 px-1 text-right font-bold text-slate-900 text-xs tabular-nums whitespace-nowrap">${a.accuracyRate}%</td>
        <td class="py-2 px-1 text-right font-semibold text-indigo-700 text-xs tabular-nums whitespace-nowrap">${a.recallRate !== null ? a.recallRate + '%' : 'N/A'}</td>
        <td class="py-2 px-1 text-right font-semibold text-amber-700 text-xs tabular-nums whitespace-nowrap">${a.specificityRate !== null ? a.specificityRate + '%' : 'N/A'}</td>
        <td class="py-2 pl-1 text-right text-xs tabular-nums whitespace-nowrap">
          <span class="font-bold ${a.disagreements > 0 ? 'text-rose-600' : 'text-slate-400'}">${a.disagreements}</span>
        </td>
      </tr>
    `;
  }).join("");
}

function setSvgRing(ringId, textId, pct) {
  const ring = document.getElementById(ringId);
  const text = document.getElementById(textId);
  if (ring) {
    const clamped = Math.min(100, Math.max(0, pct));
    ring.setAttribute("stroke-dasharray", `${clamped}, 100`);
  }
  if (text) {
    text.innerText = `${Math.round(pct)}%`;
  }
}

function renderQualityMeters(summary) {
  const acc = summary.accuracy || 0;
  const recall = summary.recall || 0;
  const spec = summary.specificity || 0;
  const total = summary.filteredCallsCount || 1;
  const errRate = +((summary.transcriptErrorsCount / total) * 100).toFixed(1);

  const mAcc = document.getElementById("meter-acc");
  if (mAcc) mAcc.innerText = `${acc}%`;
  const bAcc = document.getElementById("bar-acc");
  if (bAcc) bAcc.style.width = `${acc}%`;

  const mRec = document.getElementById("meter-recall");
  if (mRec) mRec.innerText = `${recall}%`;
  const bRec = document.getElementById("bar-recall");
  if (bRec) bRec.style.width = `${recall}%`;

  const mSpec = document.getElementById("meter-spec");
  if (mSpec) mSpec.innerText = `${spec}%`;
  const bSpec = document.getElementById("bar-spec");
  if (bSpec) bSpec.style.width = `${spec}%`;

  const mErr = document.getElementById("meter-err");
  if (mErr) mErr.innerText = `${errRate}%`;
  const bErr = document.getElementById("bar-err");
  if (bErr) bErr.style.width = `${Math.min(100, errRate * 5)}%`;

  const mTotal = document.getElementById("meter-total-eval");
  if (mTotal) mTotal.innerText = `${total.toLocaleString()} Calls`;
}

// Helper to compute balanced quality score from Recall & Specificity
function getBalancedScore(p) {
  if (p.totalEvaluated === 0) return 999;
  const r = p.recall !== null ? p.recall : null;
  const s = p.specificity !== null ? p.specificity : null;
  if (r !== null && s !== null) return (r + s) / 2;
  if (r !== null) return r;
  if (s !== null) return s;
  return p.accuracy || 100;
}

// Render Vertical Accuracy (Both Preview and Full Screen)
function renderVerticalAccuracy() {
  if (!state.data) return;

  let params = [...state.data.verticalAccuracy];

  const filterInput = document.getElementById("vertical-filter-input");
  const term = filterInput ? filterInput.value.toLowerCase().trim() : "";
  if (term) {
    params = params.filter(p => p.name.toLowerCase().includes(term));
  }

  const sortSelect = document.getElementById("vertical-sort");
  const sortBy = sortSelect ? sortSelect.value : "balanced";

  params = params.map(p => {
    const isZeroEval = p.totalEvaluated === 0;
    const balanced = isZeroEval ? null : getBalancedScore(p);
    const totalAudits = p.truePass + p.trueFail + p.falseFail + p.falsePass + p.trueNA + p.falseNA;
    return { ...p, totalAudits, balanced };
  });

  if (state.verticalColSort && state.verticalColSort.key) {
    const { key, dir } = state.verticalColSort;
    params.sort((a, b) => {
      const x = a[key], y = b[key];
      if (typeof x === "string") return dir * x.localeCompare(y);
      return dir * ((x === null || x === undefined ? -1 : x) - (y === null || y === undefined ? -1 : y));
    });
  } else if (sortBy === "balanced") {
    params.sort((a, b) => getBalancedScore(a) - getBalancedScore(b));
  } else if (sortBy === "lowest_recall") {
    params.sort((a, b) => (a.recall !== null ? a.recall : 100) - (b.recall !== null ? b.recall : 100));
  } else if (sortBy === "lowest_specificity") {
    params.sort((a, b) => (a.specificity !== null ? a.specificity : 100) - (b.specificity !== null ? b.specificity : 100));
  } else if (sortBy === "highest_recall") {
    params.sort((a, b) => (b.recall !== null ? b.recall : -1) - (a.recall !== null ? a.recall : -1));
  } else if (sortBy === "highest_specificity") {
    params.sort((a, b) => (b.specificity !== null ? b.specificity : -1) - (a.specificity !== null ? a.specificity : -1));
  } else if (sortBy === "disagreements") {
    params.sort((a, b) => b.disagreements - a.disagreements);
  } else if (sortBy === "lowest_accuracy") {
    params.sort((a, b) => a.accuracy - b.accuracy);
  } else if (sortBy === "highest_accuracy") {
    params.sort((a, b) => b.accuracy - a.accuracy);
  } else if (sortBy === "name") {
    params.sort((a, b) => a.name.localeCompare(b.name));
  } else {
    params.sort((a, b) => getBalancedScore(a) - getBalancedScore(b));
  }

  const countEl = document.getElementById("vertical-param-count");
  if (countEl) countEl.innerText = `${params.length} of ${state.data.verticalAccuracy.length} parameters · Sorted by ${state.verticalColSort && state.verticalColSort.key ? state.verticalColSort.key : (sortSelect ? sortSelect.options[sortSelect.selectedIndex].text : "Recall & Specificity")}`;

  const tableWrap = document.getElementById("vertical-table-wrap");
  const fullContainer = document.getElementById("vertical-full-container");
  const legend = document.getElementById("vertical-table-legend");
  const isTable = state.verticalViewMode !== "cards";

  if (tableWrap) tableWrap.classList.toggle("hidden", !isTable);
  if (legend) legend.classList.toggle("hidden", !isTable);
  if (fullContainer) fullContainer.classList.toggle("hidden", isTable);

  if (isTable) {
    renderVerticalAccuracyTable(params);
  } else if (fullContainer) {
    fullContainer.innerHTML = params.map((p, idx) => renderVerticalParamCard(p, idx + 1)).join("");
  }

  const previewContainer = document.getElementById("vertical-preview-list");
  const previewCount = document.getElementById("vertical-preview-count");
  if (previewContainer) {
    const previewList = [...state.data.verticalAccuracy].sort((a, b) => getBalancedScore(a) - getBalancedScore(b)).slice(0, 5);
    previewContainer.innerHTML = previewList.map((p, idx) => renderVerticalParamCard(p, idx + 1, true)).join("");
    if (previewCount) {
      previewCount.innerText = `Showing 5 of ${state.data.verticalAccuracy.length} parameters (Sorted by Lowest Recall & Specificity)`;
    }
  }

  if (window.lucide) window.lucide.createIcons();
}

const VERTICAL_TABLE_COLS = [
  ["name", "Parameter", "left", ""],
  ["truePass", "TP", "right", "True pass: Auto QA Pass, manual Pass"],
  ["trueFail", "TF", "right", "True fail: Auto QA Fail, manual Fail"],
  ["falseFail", "FF", "right", "False fail: Auto QA Fail, manual Pass"],
  ["falsePass", "FP", "right", "False pass: Auto QA Pass, manual Fail"],
  ["trueNA", "True NA", "right", "Both marked NA"],
  ["falseNA", "False NA", "right", "One side NA, the other Pass or Fail"],
  ["totalAudits", "Total", "right", "All audited calls for this parameter"],
  ["recall", "Recall", "right", "TP / (TP + FF)"],
  ["specificity", "Specificity", "right", "TF / (TF + FP)"],
  ["accuracy", "Accuracy", "right", "(TP + TF) / (TP + TF + FF + FP)"],
  ["nacc", "NA accuracy", "right", "True NA / all NA"],
  ["balanced", "Balanced", "right", "Average of recall and specificity"],
  ["disagreements", "Mismatches", "right", "Calls where Auto QA and manual differ"]
];

function setVerticalViewMode(mode) {
  state.verticalViewMode = mode === "cards" ? "cards" : "table";
  const btnT = document.getElementById("vertical-mode-table");
  const btnC = document.getElementById("vertical-mode-cards");
  const isT = state.verticalViewMode === "table";
  if (btnT) btnT.className = isT ? "px-2.5 py-1 rounded-md bg-white text-[#0F172A] shadow-xs font-bold" : "px-2.5 py-1 rounded-md text-slate-600 hover:text-slate-900";
  if (btnC) btnC.className = !isT ? "px-2.5 py-1 rounded-md bg-white text-[#0F172A] shadow-xs font-bold" : "px-2.5 py-1 rounded-md text-slate-600 hover:text-slate-900";
  renderVerticalAccuracy();
}

function onVerticalSortDropdown() {
  state.verticalColSort = { key: null, dir: 1 };
  renderVerticalAccuracy();
}

function sortVerticalCol(key) {
  const cur = state.verticalColSort || { key: null, dir: 1 };
  state.verticalColSort = cur.key === key ? { key, dir: -cur.dir } : { key, dir: key === "name" ? 1 : -1 };
  renderVerticalAccuracy();
}

function renderVerticalAccuracyTable(params) {
  const head = document.getElementById("vertical-table-head");
  const body = document.getElementById("vertical-table-body");
  if (!head || !body) return;

  const activeSort = state.verticalColSort || {};
  head.innerHTML = VERTICAL_TABLE_COLS.map(([k, label, align, hint]) => {
    const active = activeSort.key === k;
    return `<th scope="col" title="${esc(hint || label)}" aria-sort="${active ? (activeSort.dir < 0 ? "descending" : "ascending") : "none"}" class="py-2.5 px-2.5 text-${align} whitespace-nowrap cursor-pointer select-none hover:text-slate-900" onclick="sortVerticalCol('${k}')">${esc(label)}${active ? (activeSort.dir < 0 ? " ↓" : " ↑") : ""}</th>`;
  }).join("") + `<th class="py-2.5 px-2.5 text-left min-w-[140px]">Split</th>`;

  const fmtPct = v => (v === null || v === undefined ? "-" : `${Number(v).toFixed(1)}%`);
  const fmtInt = v => Number(v || 0).toLocaleString("en-IN");

  body.innerHTML = params.map(p => {
    const isZeroEval = p.totalEvaluated === 0;
    const total = p.totalAudits || 1;
    const w = v => `${((v / total) * 100).toFixed(2)}%`;
    const bal = p.balanced === null ? 100 : p.balanced;
    const statusTone = isZeroEval ? "bg-slate-100 text-slate-500" : bal >= 85 ? "bg-emerald-50 text-emerald-700" : bal >= 70 ? "bg-amber-50 text-amber-700" : "bg-rose-50 text-rose-700";
    const statusText = isZeroEval ? "All N/A" : bal >= 85 ? "Aligned" : bal >= 70 ? "Moderate" : "Needs Review";
    const recallTone = p.recall === null ? "text-slate-400" : p.recall >= 90 ? "text-emerald-700" : p.recall >= 75 ? "text-amber-700" : "text-rose-700";
    const specTone = p.specificity === null ? "text-slate-400" : p.specificity >= 80 ? "text-emerald-700" : p.specificity >= 65 ? "text-amber-700" : "text-rose-700";

    return `
      <tr class="border-b border-slate-100 hover:bg-slate-50/60 transition">
        <td class="py-2 px-2.5 text-xs">
          <div class="flex flex-wrap items-center gap-1.5">
            <span class="font-semibold text-slate-900">${esc(p.name)}</span>
            <span class="px-1.5 py-0.5 rounded text-[9.5px] font-bold ${statusTone} whitespace-nowrap">${esc(statusText)}</span>
            ${p.transcriptErrors > 0 ? `<span class="px-1.5 py-0.5 rounded text-[9.5px] font-bold bg-purple-50 text-purple-700 whitespace-nowrap">${p.transcriptErrors} err</span>` : ""}
          </div>
        </td>
        <td class="py-2 px-2.5 text-right text-xs tabular-nums text-emerald-700 font-semibold">${fmtInt(p.truePass)}</td>
        <td class="py-2 px-2.5 text-right text-xs tabular-nums text-teal-700 font-semibold">${fmtInt(p.trueFail)}</td>
        <td class="py-2 px-2.5 text-right text-xs tabular-nums ${p.falseFail ? "text-amber-700 font-semibold" : "text-slate-500"}">${fmtInt(p.falseFail)}</td>
        <td class="py-2 px-2.5 text-right text-xs tabular-nums ${p.falsePass ? "text-rose-700 font-semibold" : "text-slate-500"}">${fmtInt(p.falsePass)}</td>
        <td class="py-2 px-2.5 text-right text-xs tabular-nums text-slate-600">${fmtInt(p.trueNA)}</td>
        <td class="py-2 px-2.5 text-right text-xs tabular-nums text-slate-500">${fmtInt(p.falseNA)}</td>
        <td class="py-2 px-2.5 text-right text-xs tabular-nums font-semibold text-slate-800">${fmtInt(p.totalAudits)}</td>
        <td class="py-2 px-2.5 text-right text-xs tabular-nums font-semibold ${recallTone}">${fmtPct(p.recall)}</td>
        <td class="py-2 px-2.5 text-right text-xs tabular-nums font-semibold ${specTone}">${fmtPct(p.specificity)}</td>
        <td class="py-2 px-2.5 text-right text-xs tabular-nums font-semibold text-slate-900">${isZeroEval ? "-" : fmtPct(p.accuracy)}</td>
        <td class="py-2 px-2.5 text-right text-xs tabular-nums text-slate-600">${fmtPct(p.nacc)}</td>
        <td class="py-2 px-2.5 text-right text-xs tabular-nums font-semibold text-slate-900">${fmtPct(p.balanced)}</td>
        <td class="py-2 px-2.5 text-right text-xs tabular-nums">
          ${state.role === "admin"
            ? `<button onclick="filterByParameter(${jsArg(p.name)})" class="px-2 py-0.5 rounded-md border border-slate-200 bg-white hover:border-slate-400 hover:bg-slate-50 font-semibold text-slate-700 whitespace-nowrap" title="Inspect calls with mismatches on ${esc(p.name)}">${fmtInt(p.disagreements)} →</button>`
            : `<span class="px-2 py-0.5 rounded-md bg-slate-50 font-semibold text-slate-700 whitespace-nowrap">${fmtInt(p.disagreements)}</span>`}
        </td>
        <td class="py-2 px-2.5">
          <div class="flex h-2 w-full rounded-full overflow-hidden bg-slate-100" title="TP ${p.truePass} | TF ${p.trueFail} | FF ${p.falseFail} | FP ${p.falsePass} | T.NA ${p.trueNA} | F.NA ${p.falseNA}">
            <div class="bg-emerald-500" style="width:${w(p.truePass + p.trueFail)}"></div>
            <div class="bg-amber-400" style="width:${w(p.falseFail)}"></div>
            <div class="bg-rose-500" style="width:${w(p.falsePass)}"></div>
            <div class="bg-slate-300" style="width:${w(p.trueNA + p.falseNA)}"></div>
          </div>
        </td>
      </tr>`;
  }).join("") || `<tr><td colspan="${VERTICAL_TABLE_COLS.length + 1}" class="py-6 text-center text-xs text-slate-500">No parameters match</td></tr>`;
}

// Render individual vertical parameter card (Prioritizing Recall & Specificity)
function renderVerticalParamCard(p, rank, isCompact = false) {
  const isZeroEval = p.totalEvaluated === 0;
  const balanced = isZeroEval ? 100 : getBalancedScore(p);
  const isHigh = !isZeroEval && balanced >= 85;
  const isMedium = !isZeroEval && balanced >= 70 && balanced < 85;
  
  const statusBadgeClass = isZeroEval
    ? "text-slate-500 bg-slate-100 border-slate-200"
    : isHigh 
      ? "text-emerald-700 bg-emerald-50 border-emerald-200" 
      : isMedium 
        ? "text-amber-700 bg-amber-50 border-amber-200" 
        : "text-rose-700 bg-rose-50 border-rose-200";

  const statusLabel = isZeroEval ? "All N/A" : isHigh ? "Aligned" : isMedium ? "Moderate" : "Needs Review";
  const recallVal = p.recall !== null && p.recall !== undefined ? p.recall : null;
  const specVal = p.specificity !== null && p.specificity !== undefined ? p.specificity : null;
  const safeParamName = p.name.replace(/'/g, "\\'");

  // Compact Row for Dashboard Left Column (Top 5 preview)
  if (isCompact) {
    return `
      <div class="p-3 bg-white hover:bg-slate-50 border border-[#EAECF0] rounded-xl flex items-center justify-between gap-3 transition">
        <div class="flex items-center gap-2.5 min-w-0 flex-1">
          <span class="w-6 h-6 rounded-md bg-slate-100 text-slate-600 font-bold text-xs flex items-center justify-center shrink-0">
            #${String(rank).padStart(2, '0')}
          </span>
          <div class="min-w-0 flex-1">
            <div class="flex items-center gap-2 min-w-0">
              <h4 class="font-bold text-xs text-slate-900 truncate" title="${esc(p.name)}">${esc(p.name)}</h4>
              <span class="px-1.5 py-0.5 rounded text-[11px] font-bold border shrink-0 whitespace-nowrap ${statusBadgeClass}">
                ${esc(statusLabel)}
              </span>
            </div>
            <div class="flex flex-wrap items-center gap-x-3 gap-y-0.5 mt-1 text-[11px] text-slate-500 font-medium">
              <span class="whitespace-nowrap">Recall: <strong class="text-indigo-700 font-bold">${recallVal !== null ? recallVal + '%' : 'N/A'}</strong></span>
              <span class="whitespace-nowrap">Spec: <strong class="text-amber-700 font-bold">${specVal !== null ? specVal + '%' : 'N/A'}</strong></span>
              <span class="whitespace-nowrap">Acc: <strong class="text-slate-800 font-bold">${isZeroEval ? 'N/A' : p.accuracy + '%'}</strong></span>
              <span class="whitespace-nowrap">NA Acc: <strong class="text-slate-600 font-bold">${p.nacc !== null ? p.nacc + '%' : 'N/A'}</strong></span>
            </div>
          </div>
        </div>
        <div class="flex items-center gap-2 shrink-0">
          ${state.role === "admin"
            ? `<button onclick="filterByParameter(${jsArg(p.name)})" class="px-2.5 py-1 rounded-lg border border-slate-200 hover:border-slate-400 text-slate-700 text-[11px] font-bold transition flex items-center gap-1 shadow-xs whitespace-nowrap">
            <span>${p.disagreements} Mismatches</span>
            <i data-lucide="chevron-right" class="w-3 h-3"></i>
          </button>`
            : `<span class="px-2.5 py-1 rounded-lg bg-slate-50 border border-slate-200 text-slate-700 text-[11px] font-bold whitespace-nowrap">${p.disagreements} Mismatches</span>`}
        </div>
      </div>
    `;
  }

  // Full Detailed Card for Vertical Accuracy View (Spacious 2-row grid prevents any overlap)
  const totalAudits = p.truePass + p.trueFail + p.falseFail + p.falsePass + p.trueNA + p.falseNA;
  return `
    <div class="p-4 bg-white hover:border-slate-300 border border-[#EAECF0] rounded-xl transition shadow-xs">
      <!-- Top Row: Rank, Parameter Title, Badges & Action -->
      <div class="flex flex-wrap items-start justify-between gap-3">
        <div class="flex items-start gap-3 min-w-0 flex-1">
          <span class="w-7 h-7 rounded-lg bg-slate-100 text-slate-700 font-bold text-xs flex items-center justify-center shrink-0">
            #${String(rank).padStart(2, '0')}
          </span>
          <div class="min-w-0">
            <h4 class="font-bold text-sm text-slate-900 leading-snug break-words">${esc(p.name)}</h4>
            <div class="flex flex-wrap items-center gap-2 mt-1.5">
              <span class="px-2 py-0.5 rounded text-[11px] font-bold border whitespace-nowrap ${statusBadgeClass}">
                ${esc(statusLabel)}
              </span>
              ${p.transcriptErrors > 0 ? `
                <span class="px-2 py-0.5 rounded text-[11px] font-bold bg-purple-50 text-purple-700 border border-purple-200 flex items-center gap-1 whitespace-nowrap">
                  <i data-lucide="file-warning" class="w-3 h-3"></i>
                  <span>${p.transcriptErrors} error${p.transcriptErrors > 1 ? 's' : ''}</span>
                </span>
              ` : ''}
            </div>
          </div>
        </div>

        ${state.role === "admin" ? `<button 
          onclick="filterByParameter(${jsArg(p.name)})" 
          class="px-3 py-1.5 rounded-lg border border-slate-200 hover:border-slate-400 hover:bg-slate-50 text-slate-700 text-xs font-bold transition flex items-center gap-1.5 shadow-xs shrink-0 whitespace-nowrap cursor-pointer"
          title="Inspect calls with mismatches on ${esc(p.name)}"
        >
          <i data-lucide="filter" class="w-3 h-3 text-slate-400"></i>
          <span>${p.disagreements} Mismatches</span>
        </button>` : `<span class="px-3 py-1.5 rounded-lg bg-slate-50 border border-slate-200 text-slate-700 text-xs font-bold whitespace-nowrap shrink-0">${p.disagreements} Mismatches</span>`}
      </div>

      <!-- Bottom Row: Metrics Grid (Left) + Confusion Matrix Pills (Right) -->
      <div class="flex flex-col lg:flex-row lg:items-center justify-between gap-4 pt-3 mt-3 border-t border-slate-100">
        
        <!-- Primary Focus: Recall & Specificity Dual Indicators -->
        <div class="lg:w-[350px] shrink-0 space-y-2">
          <div class="grid grid-cols-2 gap-2.5">
            <!-- Recall Metric -->
            <div class="bg-indigo-50/70 border border-indigo-100 px-3 py-2 rounded-lg min-w-0">
              <div class="flex items-center justify-between gap-2 text-xs font-bold mb-1.5 whitespace-nowrap">
                <span class="text-indigo-900 uppercase tracking-wider text-[11px]">Recall</span>
                <span class="text-indigo-700 font-bold tabular-nums">${recallVal !== null ? recallVal + '%' : 'N/A'}</span>
              </div>
              <div class="w-full h-1.5 bg-indigo-100 rounded-full overflow-hidden">
                <div class="h-full bg-indigo-600 rounded-full" style="width: ${recallVal !== null ? recallVal : 0}%"></div>
              </div>
            </div>

            <!-- Specificity Metric -->
            <div class="bg-amber-50/70 border border-amber-100 px-3 py-2 rounded-lg min-w-0">
              <div class="flex items-center justify-between gap-2 text-xs font-bold mb-1.5 whitespace-nowrap">
                <span class="text-amber-900 uppercase tracking-wider text-[11px]">Specificity</span>
                <span class="text-amber-700 font-bold tabular-nums">${specVal !== null ? specVal + '%' : 'N/A'}</span>
              </div>
              <div class="w-full h-1.5 bg-amber-100 rounded-full overflow-hidden">
                <div class="h-full bg-amber-500 rounded-full" style="width: ${specVal !== null ? specVal : 0}%"></div>
              </div>
            </div>
          </div>

          <!-- Secondary Line: Accuracy, NA Acc & Balanced Score -->
          <div class="grid grid-cols-3 gap-2 text-xs text-slate-500 font-medium px-0.5">
            <span class="whitespace-nowrap">Accuracy: <strong class="text-slate-900 font-bold tabular-nums">${isZeroEval ? 'N/A' : p.accuracy + '%'}</strong></span>
            <span class="whitespace-nowrap text-center">NA Acc: <strong class="text-slate-800 font-bold tabular-nums">${p.nacc !== null ? p.nacc + '%' : 'N/A'}</strong></span>
            <span class="whitespace-nowrap text-right">Balanced: <strong class="text-[#0F172A] font-bold tabular-nums">${isZeroEval ? 'N/A' : balanced.toFixed(1) + '%'}</strong></span>
          </div>
        </div>

        <!-- Confusion Matrix Counts (Micro Chips) -->
        <div class="flex-1 flex flex-wrap items-center lg:justify-end gap-1.5 text-[10.5px] font-mono">
          <span class="px-2 py-1 rounded-md bg-emerald-50 text-emerald-800 border border-emerald-200/80 font-medium whitespace-nowrap" title="True Pass (Auto Pass / Manual Pass)">
            TP: <strong class="font-bold">${p.truePass}</strong>
          </span>
          <span class="px-2 py-1 rounded-md bg-teal-50 text-teal-800 border border-teal-200/80 font-medium whitespace-nowrap" title="True Fail (Auto Fail / Manual Fail)">
            TF: <strong class="font-bold">${p.trueFail}</strong>
          </span>
          <span class="px-2 py-1 rounded-md bg-amber-50 text-amber-800 border border-amber-200/80 font-medium whitespace-nowrap" title="False Fail (Auto Fail / Manual Pass)">
            FF: <strong class="font-bold">${p.falseFail}</strong>
          </span>
          <span class="px-2 py-1 rounded-md bg-rose-50 text-rose-800 border border-rose-200/80 font-medium whitespace-nowrap" title="False Pass (Auto Pass / Manual Fail)">
            FP: <strong class="font-bold">${p.falsePass}</strong>
          </span>
          <span class="px-2 py-1 rounded-md bg-slate-100 text-slate-700 border border-slate-200 font-medium whitespace-nowrap" title="True N/A (Auto NA / Manual NA)">
            True NA: <strong class="font-bold">${p.trueNA}</strong>
          </span>
          <span class="px-2 py-1 rounded-md bg-purple-50 text-purple-700 border border-purple-200/80 font-medium whitespace-nowrap" title="False N/A (NA Discrepancies)">
            False NA: <strong class="font-bold">${p.falseNA}</strong>
          </span>
          <span class="px-2 py-1 rounded-md bg-slate-900 text-white border border-slate-900 font-medium whitespace-nowrap" title="Total Audit Count (TP + TF + FF + FP + T.NA + F.NA)">
            Total: <strong class="font-bold">${totalAudits}</strong>
          </span>
        </div>

      </div>
    </div>
  `;
}

function filterByParameter(paramName) {
  if (state.role !== "admin") return;
  state.filters.parameter = paramName;
  state.filters.onlyDiscrepancies = true;
  const toggleDisc = document.getElementById("toggle-only-discrepancies");
  if (toggleDisc) toggleDisc.checked = true;

  switchView("calls");
  applyFiltersAndCompute();
}

function renderCallsTable(pagination) {
  const tbodies = [
    document.getElementById("calls-table-body"),
    document.getElementById("calls-table-body-full")
  ].filter(Boolean);

  const pageText = `Page ${pagination.page} of ${pagination.totalPages || 1} (${pagination.totalItems} calls)`;
  for (const el of [document.getElementById("calls-pagination-info"), document.getElementById("calls-pagination-info-full")]) {
    if (el) el.innerText = pageText;
  }
  for (const el of [document.getElementById("btn-prev-page"), document.getElementById("btn-prev-page-full")]) {
    if (el) el.disabled = pagination.page <= 1;
  }
  for (const el of [document.getElementById("btn-next-page"), document.getElementById("btn-next-page-full")]) {
    if (el) el.disabled = pagination.page >= pagination.totalPages;
  }

  if (pagination.items.length === 0) {
    const emptyHtml = `
      <tr>
        <td colspan="7" class="text-center py-10 text-slate-400 text-xs">
          <div class="flex flex-col items-center justify-center">
            <i data-lucide="search-x" class="w-6 h-6 mx-auto mb-2 opacity-40"></i>
            <p class="font-bold text-slate-700">No calls found matching current filters</p>
            <p class="text-xs text-slate-400 mt-0.5">Try clearing search or resetting filters</p>
            <button onclick="resetFilters()" class="mt-2.5 px-3 py-1 bg-slate-900 text-white rounded-lg text-xs font-bold shadow-xs hover:bg-slate-800 transition">
              Reset Filters
            </button>
          </div>
        </td>
      </tr>
    `;
    tbodies.forEach(tb => tb.innerHTML = emptyHtml);
    if (window.lucide) window.lucide.createIcons();
    return;
  }

  const rowsHtml = pagination.items.map(c => {
    return `
      <tr class="hover:bg-slate-50 transition border-b border-[#EAECF0]">
        <td class="py-2.5 px-3 whitespace-nowrap">
          <button onclick="openCallModal(${jsArg(c.id)})" class="font-mono text-xs font-bold text-slate-900 hover:text-indigo-600 hover:underline" title="${esc(c.id)}">
            ${c.id.length > 22 ? esc(c.id.substring(0, 20)) + '...' : esc(c.id)}
          </button>
        </td>
        <td class="py-2.5 px-3 text-slate-500 font-medium text-xs whitespace-nowrap">${esc(c.date || '-')}</td>
        <td class="py-2.5 px-3 font-semibold text-slate-800 text-xs whitespace-nowrap">${esc(c.auditor)}</td>
        <td class="py-2.5 px-3 text-slate-500 font-mono text-xs whitespace-nowrap">${esc(c.aht)}</td>
        <td class="py-2.5 px-3 whitespace-nowrap">
          <span class="px-2 py-0.5 rounded text-[11px] font-bold ${
            c.mismatchCount > 0 ? 'bg-rose-50 text-rose-700 border border-rose-200' : 'bg-slate-100 text-slate-600'
          }">
            ${c.mismatchCount} Mismatch${c.mismatchCount !== 1 ? 'es' : ''}
          </span>
        </td>
        <td class="py-2.5 px-3 text-center">
          <label class="inline-flex items-center cursor-pointer">
            <input 
              type="checkbox" 
              ${c.hasTranscriptError ? 'checked' : ''} 
              onchange="toggleCallTranscriptError(${jsArg(c.id)}, this.checked)"
              class="w-3.5 h-3.5 rounded border-slate-300 text-slate-900 focus:ring-slate-900 cursor-pointer"
            >
          </label>
        </td>
        <td class="py-2.5 px-3 text-right whitespace-nowrap">
          <button onclick="openCallModal(${jsArg(c.id)})" class="px-2.5 py-1 bg-white border border-[#EAECF0] hover:border-slate-300 text-slate-700 rounded-lg font-bold text-[11px] transition shadow-xs">
            Inspect
          </button>
        </td>
      </tr>
    `;
  }).join("");

  tbodies.forEach(tb => tb.innerHTML = rowsHtml);
  if (window.lucide) window.lucide.createIcons();
}

// Toggle Call Transcript Error (Instant in-memory + background persistence)
async function toggleCallTranscriptError(callId, isChecked) {
  const full = state.segmentCache[state.currentSegment];
  if (full) {
    const callRow = full.calls.find(c => c[0] === callId);
    if (callRow) {
      callRow[5] = isChecked ? 1 : 0;
      // Also update all parameters of this call
      for (const p of callRow[6]) {
        p[2] = isChecked ? 1 : 0;
      }
    }
  }

  // Instant UI update
  applyFiltersAndCompute();

  // Background persist
  try {
    apiWrite("/api/transcript-error/toggle", {
      body: JSON.stringify({ segmentId: state.currentSegment, callId, isError: isChecked })
    }).then(r => { if (!r.ok) showToast("Transcript error change was not saved (admin token needed)"); })
      .catch(e => console.error("Background save error:", e));
  } catch (e) {
    console.error("Error toggling transcript error:", e);
  }
}

// Toggle Parameter Transcript Error (Instant in-memory + background persistence)
async function toggleParamTranscriptError(callId, paramName, isChecked) {
  const full = state.segmentCache[state.currentSegment];
  if (full) {
    const pIdx = full.parameters.findIndex(p => p.name === paramName);
    for (const callRow of full.calls.filter(c => c[0] === callId)) {
      if (pIdx >= 0 && callRow[6][pIdx] && (callRow[6][pIdx][0] || callRow[6][pIdx][1])) {
        callRow[6][pIdx][2] = isChecked ? 1 : 0;
        callRow[5] = callRow[6].some(p => p[2] === 1) ? 1 : 0;
      }
    }
  }

  // Instant UI update
  applyFiltersAndCompute();

  // Background persist
  try {
    apiWrite("/api/transcript-error/toggle", {
      body: JSON.stringify({ segmentId: state.currentSegment, callId, paramName, isError: isChecked })
    }).then(r => { if (!r.ok) showToast("Transcript error change was not saved (admin token needed)"); })
      .catch(e => console.error("Background save error:", e));
  } catch (e) {
    console.error("Error toggling param transcript error:", e);
  }
}

async function openCallModal(callId) {
  try {
    const res = await api(`/api/call/${encodeURIComponent(state.currentSegment)}/${encodeURIComponent(callId)}`);
    const call = await res.json();
    state.currentModalCall = call;

    document.getElementById("modal-call-id").innerText = `Call ID: ${call.callId}`;
    document.getElementById("modal-meta").innerText = `Date: ${call.date || call.rawDate || '-'} | Auditor: ${call.auditor} | AHT: ${call.aht}`;
    
    const badgeMismatch = document.getElementById("modal-mismatch-badge");
    badgeMismatch.innerText = `${call.mismatchCount} Disagreement${call.mismatchCount !== 1 ? 's' : ''}`;
    badgeMismatch.className = call.mismatchCount > 0 
      ? "px-2.5 py-0.5 rounded-full text-xs font-extrabold bg-rose-100 text-rose-700" 
      : "px-2.5 py-0.5 rounded-full text-xs font-extrabold bg-emerald-100 text-emerald-700";

    document.getElementById("modal-toggle-call-error").checked = call.hasTranscriptError;

    const reasoningText = document.getElementById("modal-reasoning-text");
    reasoningText.innerText = call.reasoning || "No specific feedback or invalid outcome reasoning provided for this call.";

    const tbody = document.getElementById("modal-params-body");
    tbody.innerHTML = call.parameters.map(p => {
      const matchBadge = p.isMatch 
        ? '<span class="px-2 py-0.5 rounded-md text-[11px] font-extrabold bg-emerald-100 text-emerald-800">Match</span>'
        : '<span class="px-2 py-0.5 rounded-md text-[11px] font-extrabold bg-rose-100 text-rose-800">Mismatch</span>';

      return `
        <tr class="hover:bg-slate-50">
          <td class="py-2.5 px-4 font-bold text-slate-800">${esc(p.name)}</td>
          <td class="py-2.5 px-4">
            <span class="px-2 py-0.5 rounded text-xs font-extrabold uppercase ${getStatusBadgeClass(p.auto)}">${esc(p.auto)}</span>
          </td>
          <td class="py-2.5 px-4">
            <span class="px-2 py-0.5 rounded text-xs font-extrabold uppercase ${getStatusBadgeClass(p.manual)}">${esc(p.manual)}</span>
          </td>
          <td class="py-2.5 px-4">${matchBadge}</td>
          <td class="py-2.5 px-4 text-center">
            <input 
              type="checkbox" 
              ${p.transcriptError ? 'checked' : ''} 
              onchange="toggleParamTranscriptError(${jsArg(call.callId)}, ${jsArg(p.name)}, this.checked)"
              class="w-4 h-4 rounded text-[#0F172A] focus:ring-[#0F172A] cursor-pointer"
            >
          </td>
        </tr>
      `;
    }).join("");

    document.getElementById("call-modal").classList.remove("hidden");
    if (window.lucide) window.lucide.createIcons();
  } catch (e) {
    console.error("Error opening call modal:", e);
  }
}

function getStatusBadgeClass(status) {
  if (status === "pass") return "bg-emerald-100 text-emerald-800";
  if (status === "fail") return "bg-rose-100 text-rose-800";
  return "bg-slate-100 text-slate-600";
}

function closeCallModal() {
  document.getElementById("call-modal").classList.add("hidden");
}

function toggleCallTranscriptErrorFromModal() {
  if (!state.currentModalCall) return;
  const isChecked = document.getElementById("modal-toggle-call-error").checked;
  toggleCallTranscriptError(state.currentModalCall.callId, isChecked);
}

function renderAuditorHub(auditors) {
  const container = document.getElementById("auditor-cards-grid");
  if (!container || !auditors) return;

  container.innerHTML = auditors.map(a => {
    const initials = a.auditor.split(" ").map(w => w[0]).join("").substring(0, 2).toUpperCase() || "QA";
    const safeAuditor = a.auditor.replace(/'/g, "\\'");
    return `
      <div class="bg-white p-4 rounded-xl border border-[#EAECF0] shadow-xs flex flex-col justify-between">
        <div class="flex items-center justify-between mb-3">
          <div class="flex items-center gap-2.5">
            <div class="w-8 h-8 rounded-lg bg-slate-100 border border-slate-200 text-slate-800 font-bold flex items-center justify-center text-xs shadow-xs">
              ${esc(initials)}
            </div>
            <div>
              <h4 class="font-bold text-slate-900 text-xs">${esc(a.auditor)}</h4>
              <p class="text-[11px] text-slate-400 font-medium">Quality Auditor</p>
            </div>
          </div>
          <span class="px-2 py-0.5 rounded text-[11px] font-bold bg-slate-100 text-slate-700">
            ${a.totalCalls} Calls
          </span>
        </div>

        <!-- 4-Stat Metric Row: Accuracy, Recall, Specificity, Mismatches -->
        <div class="grid grid-cols-2 sm:grid-cols-4 gap-2 py-2.5 border-y border-[#EAECF0] text-center">
          <div class="bg-slate-50/80 rounded-lg py-1.5 px-1.5 border border-slate-100 min-w-0">
            <span class="text-[11px] font-bold text-slate-500 block uppercase tracking-wider whitespace-nowrap">Acc</span>
            <span class="text-xs font-bold text-slate-900 mt-0.5 block tabular-nums">${a.accuracyRate}%</span>
          </div>
          <div class="bg-indigo-50/60 rounded-lg py-1.5 px-1.5 border border-indigo-100/80 min-w-0">
            <span class="text-[11px] font-bold text-indigo-700 block uppercase tracking-wider whitespace-nowrap">Recall</span>
            <span class="text-xs font-bold text-indigo-800 mt-0.5 block tabular-nums">${a.recallRate !== null ? a.recallRate + '%' : 'N/A'}</span>
          </div>
          <div class="bg-amber-50/60 rounded-lg py-1.5 px-1.5 border border-amber-100/80 min-w-0">
            <span class="text-[11px] font-bold text-amber-800 block uppercase tracking-wider whitespace-nowrap">Specificity</span>
            <span class="text-xs font-bold text-amber-900 mt-0.5 block tabular-nums">${a.specificityRate !== null ? a.specificityRate + '%' : 'N/A'}</span>
          </div>
          <div class="bg-slate-50/80 rounded-lg py-1.5 px-1.5 border border-slate-100 min-w-0">
            <span class="text-[11px] font-bold text-slate-500 block uppercase tracking-wider whitespace-nowrap">Delta</span>
            <span class="text-xs font-bold ${a.disagreements > 0 ? 'text-rose-600' : 'text-slate-400'} mt-0.5 block tabular-nums">${a.disagreements}</span>
          </div>
        </div>

        <!-- Confusion Matrix breakdown micro-row -->
        <div class="flex flex-wrap items-center justify-between gap-2 text-[11px] font-mono pt-2.5 px-0.5 text-slate-500">
          <span class="whitespace-nowrap" title="True Pass">TP: <strong class="text-emerald-700">${a.tp}</strong></span>
          <span class="whitespace-nowrap" title="True Fail">TF: <strong class="text-teal-700">${a.tf}</strong></span>
          <span class="whitespace-nowrap" title="False Fail">FF: <strong class="text-amber-700">${a.ff}</strong></span>
          <span class="whitespace-nowrap" title="False Pass">FP: <strong class="text-rose-700">${a.fp}</strong></span>
          <span class="whitespace-nowrap" title="True NA">NA: <strong class="text-slate-600">${a.tna}</strong></span>
          <span class="whitespace-nowrap font-bold text-slate-800" title="Total Parameter Audits">Tot: ${a.tp + a.tf + a.ff + a.fp + a.tna}</span>
        </div>

        <button 
          onclick="filterByAuditor(${jsArg(a.auditor)})"
          class="mt-3 w-full bg-slate-50 hover:bg-slate-100 border border-slate-200 text-slate-800 text-xs font-bold py-1.5 rounded-lg transition shadow-xs flex items-center justify-center gap-1.5"
        >
          <i data-lucide="filter" class="w-3 h-3 text-slate-400"></i>
          <span>View Audits by ${esc(a.auditor)}</span>
        </button>
      </div>
    `;
  }).join("");

  if (window.lucide) window.lucide.createIcons();
}

function filterByAuditor(auditorName) {
  state.filters.auditor = auditorName;
  const select = document.getElementById("filter-auditor");
  if (select) select.value = auditorName;
  switchView("calls");
  applyFiltersAndCompute();
}

// Render Applify Charts with Chart.js
function renderCharts(data) {
  // Chart 1: Statistics of Active Parameters (Stacked Bar Chart matching Applify)
  const ctxStacked = document.getElementById("chart-stacked-parameters");
  if (ctxStacked && data.verticalAccuracy) {
    if (state.charts.stackedParams) state.charts.stackedParams.destroy();

    const topParams = data.verticalAccuracy.slice(0, 7);
    const labels = topParams.map(p => p.name.length > 14 ? p.name.substring(0, 12) + ".." : p.name);

    state.charts.stackedParams = new Chart(ctxStacked, {
      type: "bar",
      data: {
        labels: labels,
        datasets: [
          {
            label: "True Pass",
            data: topParams.map(p => p.truePass),
            backgroundColor: "#0F172A",
            borderRadius: 6
          },
          {
            label: "True Fail",
            data: topParams.map(p => p.trueFail),
            backgroundColor: "#FFA800",
            borderRadius: 6
          },
          {
            label: "Mismatches",
            data: topParams.map(p => p.disagreements),
            backgroundColor: "#FF754C",
            borderRadius: 6
          },
          {
            label: "N/A",
            data: topParams.map(p => p.trueNA),
            backgroundColor: "#E2E8F0",
            borderRadius: 6
          }
        ]
      },
      options: {
        responsive: true,
        maintainAspectRatio: false,
        plugins: {
          legend: { display: false }
        },
        scales: {
          x: { stacked: true, grid: { display: false } },
          y: { stacked: true, grid: { color: "#F1F5F9" } }
        }
      }
    });
  }

  // Chart 2: Daily Accuracy Trend (Smooth Area Chart with Orange Gradient matching Applify)
  const ctxArea = document.getElementById("chart-area-trend");
  if (ctxArea && data.dateTrend) {
    if (state.charts.areaTrend) state.charts.areaTrend.destroy();

    const dates = data.dateTrend.slice(0, 12);
    const labels = dates.map(d => d.date.length > 5 ? d.date.substring(5) : d.date);
    const values = dates.map(d => d.accuracy);

    const gradient = ctxArea.getContext('2d').createLinearGradient(0, 0, 0, 160);
    gradient.addColorStop(0, 'rgba(15, 23, 42, 0.12)');
    gradient.addColorStop(1, 'rgba(15, 23, 42, 0.0)');

    state.charts.areaTrend = new Chart(ctxArea, {
      type: "line",
      data: {
        labels: labels,
        datasets: [{
          label: "Accuracy %",
          data: values,
          borderColor: "#0F172A",
          backgroundColor: gradient,
          fill: true,
          tension: 0.35,
          borderWidth: 2,
          pointRadius: 2.5,
          pointBackgroundColor: "#0F172A"
        }]
      },
      options: {
        responsive: true,
        maintainAspectRatio: false,
        plugins: {
          legend: { display: false },
          tooltip: {
            titleFont: { size: 10 },
            bodyFont: { size: 10 }
          }
        },
        scales: {
          x: { 
            grid: { display: false },
            ticks: { font: { size: 9 }, color: "#94A3B8" }
          },
          y: { 
            min: Math.max(0, Math.floor(Math.min(...values, 70) / 10) * 10), 
            max: 100, 
            grid: { color: "#F1F5F9" },
            ticks: { font: { size: 9 }, color: "#94A3B8" }
          }
        }
      }
    });
  }

  // Chart 3: Concentric Dual Ring Donut (matching Applify's Candidates by Gender)
  const ctxGender = document.getElementById("chart-gender-concentric");
  if (ctxGender) {
    if (state.charts.genderConcentric) state.charts.genderConcentric.destroy();

    const maleCalls = state.segments.filter(s => s.gender === "Male").reduce((a, c) => a + c.totalCalls, 0) || 5960;
    const femaleCalls = state.segments.filter(s => s.gender === "Female").reduce((a, c) => a + c.totalCalls, 0) || 2495;

    state.charts.genderConcentric = new Chart(ctxGender, {
      type: "doughnut",
      data: {
        labels: ["Male Cohort", "Female Cohort"],
        datasets: [{
          data: [maleCalls, femaleCalls],
          backgroundColor: ["#0F172A", "#FF754C"],
          borderWidth: 0,
          cutout: "75%"
        }]
      },
      options: {
        responsive: true,
        maintainAspectRatio: false,
        plugins: {
          legend: { display: false }
        }
      }
    });
  }
}

// Navigation & View Switching
function switchView(viewName) {
  if (state.role !== "admin") viewName = "vertical";
  state.currentView = viewName;

  document.querySelectorAll(".nav-item").forEach(el => {
    el.classList.remove("active", "bg-[#E8F1F8]", "text-[#0F172A]", "font-bold");
    el.classList.add("text-slate-600", "font-medium");
    const icon = el.querySelector("i");
    if (icon) {
      icon.classList.remove("text-slate-700");
      icon.classList.add("text-slate-400");
    }
  });

  const navBtn = document.getElementById(`nav-${viewName}`);
  if (navBtn) {
    navBtn.classList.add("active", "bg-[#E8F1F8]", "text-[#0F172A]", "font-bold");
    navBtn.classList.remove("text-slate-600", "font-medium");
    const icon = navBtn.querySelector("i");
    if (icon) {
      icon.classList.add("text-slate-700");
      icon.classList.remove("text-slate-400");
    }
  }

  document.getElementById("view-dashboard").classList.toggle("hidden", viewName !== "dashboard");
  document.getElementById("view-vertical").classList.toggle("hidden", viewName !== "vertical");
  document.getElementById("view-calls").classList.toggle("hidden", viewName !== "calls");
  document.getElementById("view-auditors").classList.toggle("hidden", viewName !== "auditors");
  const viewPipeline = document.getElementById("view-pipeline");
  if (viewPipeline) viewPipeline.classList.toggle("hidden", viewName !== "pipeline");
  const viewDumps = document.getElementById("view-dumps");
  if (viewDumps) viewDumps.classList.toggle("hidden", viewName !== "dumps");
  const viewReview = document.getElementById("view-review");
  if (viewReview) viewReview.classList.toggle("hidden", viewName !== "review");

  // Show global segment pills and dashboard filters only on tabs that actually use them
  const showSegmentBar = ["dashboard", "vertical", "calls", "auditors", "pipeline"].includes(viewName);
  const showFilterBar = ["dashboard", "vertical", "calls", "auditors"].includes(viewName);
  const segBar = document.getElementById("segment-selector-bar");
  if (segBar) segBar.classList.toggle("hidden", !showSegmentBar);
  const filterBar = document.getElementById("dashboard-filter-bar");
  if (filterBar) filterBar.classList.toggle("hidden", !showFilterBar);
  const segBadge = document.getElementById("active-segment-badge");
  if (segBadge) segBadge.classList.toggle("hidden", !showSegmentBar);
  const sheetBadge = document.getElementById("active-segment-sheet-badge");
  if (sheetBadge) {
    const activeSeg = state.segments.find(s => s.id === state.currentSegment);
    sheetBadge.classList.toggle("hidden", !showSegmentBar || !activeSeg || !activeSeg.sheetUrl);
  }
  const searchWrap = document.getElementById("global-search-wrap");
  if (searchWrap) searchWrap.classList.toggle("hidden", state.role !== "admin" || !showFilterBar);

  const titles = {
    dashboard: "Dashboard",
    vertical: "Accuracy (Vertical)",
    calls: "Call Explorer",
    auditors: "Auditors Hub",
    pipeline: "Accuracy Pipeline",
    dumps: "Parameter Summary",
    review: "Daily Fail Review"
  };
  const pageTitle = document.getElementById("page-title");
  if (pageTitle) pageTitle.innerText = titles[viewName] || "Dashboard";

  try {
    history.replaceState(null, null, "#" + viewName);
  } catch (e) {}

  if (viewName === "vertical") renderVerticalAccuracy();
  if (viewName === "dumps" && window.DumpAnalyzer) window.DumpAnalyzer.onShow();
  if (viewName === "review" && window.ReviewMailer) window.ReviewMailer.onShow();
  if (viewName === "pipeline") {
    loadPipelineConfig();
    loadPipelineData(state.currentSegment);
  }
  if (window.lucide) window.lucide.createIcons();
}

// Add Segment Modal Handlers
async function fetchSheetNames(fileName) {
  if (!fileName) return;
  try {
    const url = `/api/sheets?file=${encodeURIComponent(fileName)}`;
    const res = await api(url);
    const sheets = await res.json();
    const select = document.getElementById("new-segment-sheet");
    if (select && Array.isArray(sheets)) {
      select.innerHTML = sheets.map(s => `<option value="${esc(s)}">${esc(s)}</option>`).join("");
    }
  } catch (e) {
    console.error("Error fetching sheets:", e);
  }
}

async function loadSheetLinkPresets() {
  const select = document.getElementById("quick-select-sheet-preset");
  if (!select || select.options.length > 1) return;
  try {
    const res = await api("/api/sheet-links");
    if (!res.ok) return;
    const links = await res.json();
    select.innerHTML = `<option value="">-- Choose an existing sheet or enter custom below --</option>` +
      links.map(l => `<option value="${esc(l.url)}">${esc(l.name)}</option>`).join("");
  } catch (e) { /* admin only */ }
}

function openAddSegmentModal() {
  if (state.role !== "admin") return;
  document.getElementById("add-segment-modal").classList.remove("hidden");
  loadSheetLinkPresets();
  const statusEl = document.getElementById("google-sheet-status");
  if (statusEl) statusEl.innerHTML = "";
  const saveStatus = document.getElementById("save-segment-status");
  if (saveStatus) saveStatus.innerText = "";
  const uploadStatus = document.getElementById("upload-status");
  if (uploadStatus) uploadStatus.innerText = "";
  if (window.lucide) window.lucide.createIcons();
}

function closeAddSegmentModal() {
  document.getElementById("add-segment-modal").classList.add("hidden");
}

function handlePresetSheetChange(val) {
  const urlInput = document.getElementById("new-segment-sheet-url");
  if (!val) return;
  if (urlInput) {
    urlInput.value = val;
    fetchTabsFromGoogleSheet();
  }
}

async function fetchTabsFromGoogleSheet() {
  const urlInput = document.getElementById("new-segment-sheet-url");
  const url = urlInput ? urlInput.value.trim() : "";
  const statusEl = document.getElementById("google-sheet-status");
  const btn = document.getElementById("btn-fetch-sheet-tabs");
  const btnText = document.getElementById("fetch-tabs-btn-text");
  const select = document.getElementById("new-segment-sheet");
  
  if (!url) {
    alert("Please paste a valid Google Sheet link (e.g. https://docs.google.com/spreadsheets/d/...).");
    return;
  }

  if (btn) btn.disabled = true;
  if (btnText) btnText.innerText = "Connecting...";
  if (statusEl) statusEl.innerHTML = `<span class="text-slate-600">Connecting to Google Sheet & fetching tabs...</span>`;

  try {
    const res = await apiWrite("/api/sheets-from-url", { body: JSON.stringify({ url }) });
    const result = await res.json();
    
    if (result.success && Array.isArray(result.sheets) && result.sheets.length > 0) {
      state.uploadedFilePath = result.fileName;
      
      // Populate select dropdown
      select.innerHTML = result.sheets.map(s => `<option value="${esc(s)}">${esc(s)}</option>`).join("");
      
      if (statusEl) {
        statusEl.innerHTML = `<span class="text-emerald-600 font-semibold">✓ Found ${result.sheets.length} tabs in sheet. Select a tab below!</span>`;
      }
      
      // Auto-suggest segment name from first tab
      handleTabSelected(result.sheets[0]);
    } else {
      if (statusEl) {
        statusEl.innerHTML = `<span class="text-rose-600 font-semibold">✕ Failed: ${esc(result.error || "No tabs found")}</span>`;
      }
    }
  } catch (e) {
    if (statusEl) statusEl.innerHTML = `<span class="text-rose-600 font-semibold">✕ Error: ${esc(e.message)}</span>`;
  } finally {
    if (btn) btn.disabled = false;
    if (btnText) btnText.innerText = "Fetch Tabs";
    if (window.lucide) window.lucide.createIcons();
  }
}

function handleTabSelected(tabName) {
  if (!tabName) return;
  const nameInput = document.getElementById("new-segment-name");
  const categoryInput = document.getElementById("new-segment-category");
  const genderSelect = document.getElementById("new-segment-gender");
  
  if (nameInput) {
    nameInput.value = tabName;
  }
  
  const lower = tabName.toLowerCase();
  if (genderSelect) {
    if (lower.includes("female")) genderSelect.value = "Female";
    else if (lower.includes("male")) genderSelect.value = "Male";
    else genderSelect.value = "All";
  }
  
  if (categoryInput) {
    if (lower.includes("presales")) categoryInput.value = "Presales";
    else if (lower.includes("pc")) categoryInput.value = "PC Segment";
    else if (lower.match(/month\s*\d+/)) {
      const m = lower.match(/month\s*(\d+)/);
      categoryInput.value = `Month ${m[1]}`;
    } else if (lower.match(/o\d+/)) {
      const m = lower.match(/o(\d+)/);
      categoryInput.value = `Month ${m[1]}`;
    } else {
      categoryInput.value = "Custom";
    }
  }
}

async function handleFileUpload(input) {
  if (!input.files || input.files.length === 0) return;
  const file = input.files[0];
  const formData = new FormData();
  formData.append("file", file);

  const status = document.getElementById("upload-status");
  if (status) status.innerText = "Uploading & analyzing file...";

  try {
    const res = await apiWrite("/api/upload-excel", { body: formData });
    const result = await res.json();
    if (result.success) {
      state.uploadedFilePath = result.fileName;
      const select = document.getElementById("new-segment-sheet");
      if (select && Array.isArray(result.sheets)) {
        select.innerHTML = result.sheets.map(s => `<option value="${esc(s)}">${esc(s)}</option>`).join("");
      }
      if (status) status.innerText = `Uploaded: ${result.filename} (${result.sheets.length} sheets found)`;
      if (result.sheets.length > 0) handleTabSelected(result.sheets[0]);
    } else {
      if (status) status.innerText = `Upload failed: ${result.error}`;
    }
  } catch (e) {
    if (status) status.innerText = `Error: ${e.message}`;
  }
}

async function submitNewSegment() {
  const name = document.getElementById("new-segment-name").value.trim();
  const sheetName = document.getElementById("new-segment-sheet").value;
  const category = document.getElementById("new-segment-category").value.trim() || "Custom";
  const gender = document.getElementById("new-segment-gender").value;
  const sheetUrl = document.getElementById("new-segment-sheet-url") ? document.getElementById("new-segment-sheet-url").value.trim() : "";
  const statusEl = document.getElementById("save-segment-status");
  const btn = document.getElementById("btn-save-segment");

  if (!name || !sheetName) {
    alert("Please select a sheet tab and enter a segment name.");
    return;
  }
  if (!state.uploadedFilePath) {
    alert("Load a Google Sheet link or upload a workbook first.");
    return;
  }

  if (btn) btn.disabled = true;
  if (statusEl) statusEl.innerText = "Adding segment & calculating accuracy...";

  try {
    const payload = {
      id: name.toLowerCase().replace(/[^a-z0-9_-]/g, "-"),
      name,
      sheetName,
      fileName: state.uploadedFilePath,
      sheetUrl: sheetUrl || undefined,
      category,
      gender
    };

    const res = await apiWrite("/api/segments/add", { body: JSON.stringify(payload) });

    const result = await res.json();
    if (result.success) {
      if (statusEl) statusEl.innerText = "✓ Segment added!";
      state.segmentCache = {};
      closeAddSegmentModal();
      await loadSegments();
      showToast(`✓ Segment "${name}" added successfully!`);
      await switchSegment(result.segment.id);
    } else {
      alert("Error: " + (result.error || "Failed to add segment"));
      if (statusEl) statusEl.innerText = "";
    }
  } catch (e) {
    alert("Error: " + e.message);
    if (statusEl) statusEl.innerText = "";
  } finally {
    if (btn) btn.disabled = false;
  }
}

// Live Google Sheet Sync Modal Handlers
function openLiveSheetModal() {
  document.getElementById("live-sheet-modal").classList.remove("hidden");
  if (window.lucide) window.lucide.createIcons();
}

function closeLiveSheetModal() {
  document.getElementById("live-sheet-modal").classList.add("hidden");
}

function formatAgo(iso) {
  if (!iso) return "never";
  const mins = Math.round((Date.now() - new Date(iso).getTime()) / 60000);
  if (mins < 1) return "just now";
  if (mins < 60) return `${mins} min ago`;
  const h = Math.round(mins / 60);
  return h < 48 ? `${h} h ago` : new Date(iso).toLocaleString();
}

async function readJsonSafe(res) {
  const txt = await res.text();
  if (!txt) {
    if (!res.ok) throw new Error(`Server returned HTTP ${res.status} with an empty response`);
    return {};
  }
  try {
    return JSON.parse(txt);
  } catch (e) {
    throw new Error(`Server returned invalid response (HTTP ${res.status})`);
  }
}

async function pollSyncUntilDone(onProgress, timeoutMs = 180000) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    await new Promise(r => setTimeout(r, 1200));
    const st = await checkLiveSheetStatus();
    if (st && onProgress) onProgress(st);
    if (st && !st.syncing) return st;
  }
  throw new Error("Sync is still running in the background; check Sync Status in a moment.");
}

async function checkLiveSheetStatus() {
  try {
    const res = await api("/api/live-sheet/status");
    const status = await readJsonSafe(res);
    const dot = document.getElementById("live-indicator-dot");
    const text = document.getElementById("live-indicator-text");
    const lastSyncTime = document.getElementById("live-sync-last-time");
    const container = document.getElementById("live-sheets-container");
    const sheets = Array.isArray(status.sheets) ? status.sheets : [];
    const okCount = sheets.filter(s => s.status === "ok").length;
    const stale = !status.lastSuccessAt || (Date.now() - new Date(status.lastSuccessAt).getTime()) > 2 * (status.autoSyncMinutes || 30) * 60000;
    const problems = sheets.length - okCount + (status.segmentErrors || []).length;

    if (dot) dot.className = `w-2.5 h-2.5 rounded-full ${problems || stale ? "bg-amber-400" : "bg-emerald-500 animate-pulse"}`;
    const prog = status.syncing && status.progress ? ` (${status.progress.done}/${status.progress.total})` : "";
    if (text) text.innerText = status.syncing ? `Syncing${prog}...` : `${okCount}/${sheets.length} sheets synced`;
    if (lastSyncTime) lastSyncTime.innerText = `Last successful sync: ${formatAgo(status.lastSuccessAt)}${stale ? " (stale)" : ""}`;
    if (state.lastSyncedAt === undefined) state.lastSyncedAt = status.lastSuccessAt || null;
    if (state.lastDataVersion === undefined && typeof status.dataVersion === "number") state.lastDataVersion = status.dataVersion;

    if (container) {
      const segErr = (status.segmentErrors || []).map(e => `<div class="p-2 mb-2 rounded-lg bg-rose-50 border border-rose-200 text-xs text-rose-700"><b>${esc(e.name)}:</b> ${esc(e.error)}</div>`).join("");
      container.innerHTML = segErr + sheets.map(sheet => {
        const ok = sheet.status === "ok";
        const label = ok ? "Synced" : sheet.status === "never_synced" ? "Not synced yet" : "Sync failed";
        return `
        <div class="p-3 bg-slate-50/70 hover:bg-slate-50 rounded-xl border border-slate-200 transition">
          <div class="flex items-center justify-between mb-2">
            <div class="flex items-center gap-2">
              <span class="w-2 h-2 rounded-full ${ok ? "bg-emerald-500" : "bg-amber-400"}"></span>
              <span class="text-xs font-bold text-slate-900">${esc(sheet.name)}</span>
              <span class="text-[11px] font-semibold px-2 py-0.5 rounded-full ${ok ? "bg-emerald-100/80 text-emerald-800 border border-emerald-200" : "bg-amber-50 text-amber-800 border border-amber-200"}">${esc(label)}</span>
            </div>
            ${sheet.url ? `<a href="${esc(sheet.url)}" target="_blank" rel="noopener" class="text-xs text-indigo-600 hover:text-indigo-800 font-semibold flex items-center gap-1 hover:underline">
              <span>Open Sheet</span>
              <i data-lucide="external-link" class="w-3 h-3"></i>
            </a>` : ""}
          </div>
          <div class="text-xs text-slate-500 mb-2">Checked ${esc(formatAgo(sheet.lastCheckedAt))}${sheet.error ? ` &middot; <span class="text-rose-600">${esc(sheet.error)}</span>` : ""}</div>
          <div class="flex flex-wrap items-center gap-1.5">
            <span class="text-[11px] text-slate-400 font-semibold uppercase tracking-wider">Segments:</span>
            ${(sheet.segments || []).map(seg => `<span class="px-2 py-0.5 rounded text-xs font-medium bg-white border border-slate-200/80 text-slate-700 shadow-2xs">${esc(seg)}</span>`).join("")}
          </div>
        </div>`;
      }).join("");
      if (window.lucide) window.lucide.createIcons();
    }
    return status;
  } catch (e) {
    console.error("Error checking live sheet status:", e);
  }
}

// Sheet links and the sync interval are fixed on the server (server/segments.js, AUTO_SYNC_MINUTES)
async function saveAndSyncLiveSheets() {
  return triggerManualLiveSync();
}

async function triggerManualLiveSync() {
  const statusMsg = document.getElementById("live-sync-status-msg");
  const spinner = document.getElementById("modal-sync-spinner");
  const btn = document.getElementById("btn-sync-all-modal");

  if (statusMsg) statusMsg.innerHTML = `<span class="text-indigo-600">Syncing all 5 Google Sheets live from Google Drive...</span>`;
  if (spinner) spinner.classList.add("animate-spin");
  if (btn) btn.disabled = true;

  try {
    const res = await apiWrite("/api/live-sheet/sync?async=1");
    let result = await readJsonSafe(res);
    if (!res.ok) throw new Error(result.error || `HTTP ${res.status}`);

    if (result.syncing || result.started) {
      const st = await pollSyncUntilDone(s => {
        if (statusMsg && s.progress) {
          statusMsg.innerHTML = `<span class="text-indigo-600">Syncing Google Sheets (${s.progress.done}/${s.progress.total} done)...</span>`;
        }
      });
      const sheets = st.sheets || [];
      const failed = sheets.filter(x => x.status !== "ok");
      result = {
        success: failed.length === 0 && sheets.length > 0,
        partial: failed.length > 0 && failed.length < sheets.length,
        syncedSheets: sheets,
        error: failed.length === sheets.length ? "All sheets failed" : null
      };
    }

    if (result.success || result.partial) {
      const failed = (result.syncedSheets || []).filter(x => x.status !== "ok");
      if (statusMsg) statusMsg.innerHTML = failed.length
        ? `<span class="text-amber-600">Synced with problems: ${esc(failed.map(f => `${f.name} (${f.error})`).join(", "))}</span>`
        : `<span class="text-emerald-600">✓ All sheets synced at ${new Date().toLocaleTimeString()}</span>`;
      state.segmentCache = {}; // Invalidate cache
      await checkLiveSheetStatus();
      await loadSegments();
      await loadSegmentFull(state.currentSegment);
      showToast(failed.length ? "Sync finished with problems" : "✓ Google Sheets synced");
    } else {
      if (statusMsg) statusMsg.innerHTML = `<span class="text-rose-600">✕ Sync failed: ${esc(result.error || "Check sheet sharing settings")}</span>`;
    }
  } catch (e) {
    if (statusMsg) statusMsg.innerHTML = `<span class="text-rose-600">✕ Error: ${esc(e.message)}</span>`;
  } finally {
    if (spinner) spinner.classList.remove("animate-spin");
    if (btn) btn.disabled = false;
  }
}

// Export Vertical Accuracy parameters to CSV
function exportVerticalAccuracy() {
  if (!state.data || !state.data.verticalAccuracy) {
    alert("No data available to export.");
    return;
  }

  const sortSelect = document.getElementById("vertical-sort");
  const sortBy = sortSelect ? sortSelect.value : "balanced";
  let params = [...state.data.verticalAccuracy];

  if (sortBy === "balanced") {
    params.sort((a, b) => getBalancedScore(a) - getBalancedScore(b));
  } else if (sortBy === "lowest_recall") {
    params.sort((a, b) => (a.recall !== null ? a.recall : 100) - (b.recall !== null ? b.recall : 100));
  } else if (sortBy === "lowest_specificity") {
    params.sort((a, b) => (a.specificity !== null ? a.specificity : 100) - (b.specificity !== null ? b.specificity : 100));
  } else if (sortBy === "highest_recall") {
    params.sort((a, b) => (b.recall !== null ? b.recall : -1) - (a.recall !== null ? a.recall : -1));
  } else if (sortBy === "highest_specificity") {
    params.sort((a, b) => (b.specificity !== null ? b.specificity : -1) - (a.specificity !== null ? a.specificity : -1));
  } else if (sortBy === "disagreements") {
    params.sort((a, b) => b.disagreements - a.disagreements);
  } else if (sortBy === "lowest_accuracy") {
    params.sort((a, b) => a.accuracy - b.accuracy);
  } else if (sortBy === "highest_accuracy") {
    params.sort((a, b) => b.accuracy - a.accuracy);
  } else if (sortBy === "name") {
    params.sort((a, b) => a.name.localeCompare(b.name));
  }

  const headers = ["Rank", "Parameter Name", "Recall %", "Specificity %", "Balanced Score %", "Accuracy %", "NA Accuracy %", "True Pass", "True Fail", "False Fail (Auto Fail/Manual Pass)", "False Pass (Auto Pass/Manual Fail)", "True NA", "False NA", "Total Disagreements", "Transcript Errors"];
  const rows = params.map((p, idx) => {
    const balanced = getBalancedScore(p);
    return [
      idx + 1,
      `"${p.name.replace(/"/g, '""')}"`,
      p.recall !== null ? `${p.recall}%` : "N/A",
      p.specificity !== null ? `${p.specificity}%` : "N/A",
      `${balanced.toFixed(1)}%`,
      `${p.accuracy}%`,
      p.nacc !== null ? `${p.nacc}%` : "N/A",
      p.truePass,
      p.trueFail,
      p.falseFail,
      p.falsePass,
      p.trueNA,
      p.falseNA,
      p.disagreements,
      p.transcriptErrors
    ].join(",");
  });

  const csvContent = "data:text/csv;charset=utf-8," + [headers.join(","), ...rows].join("\n");
  const encodedUri = encodeURI(csvContent);
  const link = document.createElement("a");
  link.setAttribute("href", encodedUri);
  link.setAttribute("download", `${state.currentSegment}_quality_accuracy_by_recall_specificity.csv`);
  document.body.appendChild(link);
  link.click();
  document.body.removeChild(link);
}

// Instant Live Refresh directly from Dashboard Header
async function refreshDashboardLive(btn) {
  const refreshBtn = btn || document.getElementById("btn-refresh-live");
  const refreshIcon = document.getElementById("refresh-icon");
  const refreshText = document.getElementById("refresh-text");
  
  if (refreshBtn) refreshBtn.disabled = true;
  if (refreshIcon) refreshIcon.classList.add("animate-spin");
  if (refreshText) refreshText.innerText = "Syncing Sheets...";
  
  try {
    const res = await apiWrite("/api/live-sheet/sync?async=1");
    let result = await readJsonSafe(res);
    if (!res.ok) throw new Error(result.error || `HTTP ${res.status}`);

    if (result.syncing || result.started) {
      const st = await pollSyncUntilDone(s => {
        if (refreshText && s.progress) refreshText.innerText = `Syncing (${s.progress.done}/${s.progress.total})...`;
      });
      const sheets = st.sheets || [];
      const okCount = sheets.filter(x => x.status === "ok").length;
      result = {
        success: okCount === sheets.length && sheets.length > 0,
        partial: okCount > 0 && okCount < sheets.length,
        error: okCount === 0 ? "all sheets failed, see the sync panel" : null
      };
    }

    if (result.success || result.partial) {
      // Invalidate frontend cache
      state.segmentCache = {};
      
      // Update live status & reload segments
      await checkLiveSheetStatus();
      await loadSegments();
      await loadSegmentFull(state.currentSegment);
      
      if (refreshText) refreshText.innerText = "Updated Just Now!";
      setTimeout(() => {
        if (refreshText) refreshText.innerText = "Refresh Data";
        if (refreshBtn) refreshBtn.disabled = false;
        if (refreshIcon) refreshIcon.classList.remove("animate-spin");
      }, 2000);
      
      showToast(result.success ? "✓ Google Sheets synced" : "Synced with problems: check the sync panel");
    } else {
      if (refreshText) refreshText.innerText = "Sync Failed";
      showToast("Sync failed: " + (result.error || "check the sync panel"));
      if (refreshBtn) refreshBtn.disabled = false;
      if (refreshIcon) refreshIcon.classList.remove("animate-spin");
    }
  } catch (err) {
    console.error("Live refresh failed:", err);
    if (refreshText) refreshText.innerText = "Error";
    showToast("Sync error: " + (err && err.message ? err.message : "unknown error"));
    if (refreshBtn) refreshBtn.disabled = false;
    if (refreshIcon) refreshIcon.classList.remove("animate-spin");
  }
}

// Minimal Toast notification
function showToast(message) {
  let toast = document.getElementById("dashboard-toast");
  if (!toast) {
    toast = document.createElement("div");
    toast.id = "dashboard-toast";
    toast.className = "fixed bottom-5 right-5 z-50 bg-[#0F172A] text-white px-4 py-2.5 rounded-xl shadow-xl text-xs font-semibold flex items-center gap-2 border border-slate-700 transition-all duration-300 transform translate-y-12 opacity-0";
    document.body.appendChild(toast);
  }
  toast.innerHTML = `<span class="w-2 h-2 rounded-full bg-emerald-400 animate-ping"></span><span>${esc(message)}</span>`;
  toast.classList.remove("translate-y-12", "opacity-0");
  toast.classList.add("translate-y-0", "opacity-100");
  
  setTimeout(() => {
    toast.classList.remove("translate-y-0", "opacity-100");
    toast.classList.add("translate-y-12", "opacity-0");
  }, 3500);
}

// =================================================================
// AUTO QA ACCURACY PIPELINE ENGINE (TRAYA SPECIFICATION)
// =================================================================

function switchPipelineSubTab(subTab) {
  state.pipeline.currentSubTab = subTab;
  const subtabs = ["status", "weekly", "failures", "allweeks", "quality"];
  subtabs.forEach(tab => {
    const content = document.getElementById(`subtab-content-${tab}`);
    const btn = document.getElementById(`btn-subtab-${tab}`);
    if (content) content.classList.toggle("hidden", tab !== subTab);
    if (btn) {
      if (tab === subTab) {
        btn.classList.add("border-[#0F172A]", "text-slate-900", "font-bold");
        btn.classList.remove("border-transparent", "text-slate-500", "font-semibold");
      } else {
        btn.classList.remove("border-[#0F172A]", "text-slate-900", "font-bold");
        btn.classList.add("border-transparent", "text-slate-500", "font-semibold");
      }
    }
  });
  if (window.lucide) window.lucide.createIcons();
}

async function loadPipelineConfig() {
  try {
    const res = await api("/api/pipeline/config");
    const body = await res.json();
    const cfg = body.config || body;
    state.pipeline.config = cfg;
    updatePipelineLegend(cfg);
  } catch (err) {
    console.error("Failed to load pipeline config:", err);
  }
}

function updatePipelineLegend(cfg) {
  if (!cfg) return;
  const recTarget = Math.round((cfg.recall_threshold || 0.9) * 100);
  const specTarget = Math.round((cfg.specificity_threshold || 0.8) * 100);
  const tol = Math.round((cfg.tolerance_pp || 0.02) * 100);
  const recFlag = recTarget - tol;
  const specFlag = specTarget - tol;

  const elRecT = document.getElementById("legend-recall-target");
  if (elRecT) elRecT.innerText = `≥${recTarget}%`;
  const elSpecT = document.getElementById("legend-spec-target");
  if (elSpecT) elSpecT.innerText = `≥${specTarget}%`;
  const elRecF = document.getElementById("legend-recall-flag");
  if (elRecF) elRecF.innerText = `<${recFlag}%`;
  const elSpecF = document.getElementById("legend-spec-flag");
  if (elSpecF) elSpecF.innerText = `<${specFlag}%`;

  const elWp = document.getElementById("legend-week-floor-p");
  if (elWp) elWp.innerText = cfg.week_floor_pass_side || 10;
  const elWf = document.getElementById("legend-week-floor-f");
  if (elWf) elWf.innerText = cfg.week_floor_fail_side || 5;
  const elBp = document.getElementById("legend-base-floor-p");
  if (elBp) elBp.innerText = cfg.base_floor_pass_side || 30;
  const elBf = document.getElementById("legend-base-floor-f");
  if (elBf) elBf.innerText = cfg.base_floor_fail_side || 15;
}

function openThresholdModal() {
  const modal = document.getElementById("threshold-modal");
  if (!modal) return;
  modal.classList.remove("hidden");
  const cfg = state.pipeline.config || {};

  const setVal = (id, val) => {
    const el = document.getElementById(id);
    if (el) el.value = val;
  };

  setVal("cfg-recall-threshold", Math.round((cfg.recall_threshold ?? 0.90) * 100));
  setVal("cfg-spec-threshold", Math.round((cfg.specificity_threshold ?? 0.80) * 100));
  setVal("cfg-tolerance-pp", ((cfg.tolerance_pp ?? 0.02) * 100).toFixed(1));
  setVal("cfg-week-floor-p", cfg.week_floor_pass_side ?? 10);
  setVal("cfg-week-floor-f", cfg.week_floor_fail_side ?? 5);
  setVal("cfg-base-floor-p", cfg.base_floor_pass_side ?? 30);
  setVal("cfg-base-floor-f", cfg.base_floor_fail_side ?? 15);
  setVal("cfg-rep-weeks", cfg.repetitive_min_red_weeks ?? 2);
  setVal("cfg-rep-months", cfg.repetitive_min_red_months ?? 2);
  setVal("cfg-allweeks-min", cfg.all_weeks_min_judged ?? 3);
  setVal("cfg-worsening-drop", Math.round((cfg.worsening_drop_pp ?? 0.03) * 100));
  setVal("cfg-overcorr-gain", Math.round((cfg.over_corrected_recall_gain_pp ?? 0.05) * 100));
  setVal("cfg-overcorr-drop", Math.round((cfg.over_corrected_specificity_drop_pp ?? 0.20) * 100));
  setVal("cfg-auditor-errors", cfg.auditor_flag_min_errors ?? 15);
  setVal("cfg-auditor-share", Math.round((cfg.auditor_flag_share ?? 0.40) * 100));
  setVal("cfg-auditor-ratio", cfg.auditor_flag_ratio ?? 2.0);
  setVal("cfg-burst-share", Math.round((cfg.burst_top2_share ?? 0.60) * 100));

  if (window.lucide) window.lucide.createIcons();
}

function closeThresholdModal() {
  const modal = document.getElementById("threshold-modal");
  if (modal) modal.classList.add("hidden");
}

async function saveThresholds() {
  const getNum = (id, def) => {
    const el = document.getElementById(id);
    return el && el.value !== "" ? parseFloat(el.value) : def;
  };

  const payload = {
    recall_threshold: getNum("cfg-recall-threshold", 90) / 100,
    specificity_threshold: getNum("cfg-spec-threshold", 80) / 100,
    tolerance_pp: getNum("cfg-tolerance-pp", 2) / 100,
    week_floor_pass_side: Math.round(getNum("cfg-week-floor-p", 10)),
    week_floor_fail_side: Math.round(getNum("cfg-week-floor-f", 5)),
    base_floor_pass_side: Math.round(getNum("cfg-base-floor-p", 30)),
    base_floor_fail_side: Math.round(getNum("cfg-base-floor-f", 15)),
    repetitive_min_red_weeks: Math.round(getNum("cfg-rep-weeks", 2)),
    repetitive_min_red_months: Math.round(getNum("cfg-rep-months", 2)),
    all_weeks_min_judged: Math.round(getNum("cfg-allweeks-min", 3)),
    worsening_drop_pp: getNum("cfg-worsening-drop", 3) / 100,
    over_corrected_recall_gain_pp: getNum("cfg-overcorr-gain", 5) / 100,
    over_corrected_specificity_drop_pp: getNum("cfg-overcorr-drop", 20) / 100,
    auditor_flag_min_errors: Math.round(getNum("cfg-auditor-errors", 15)),
    auditor_flag_share: getNum("cfg-auditor-share", 40) / 100,
    auditor_flag_ratio: getNum("cfg-auditor-ratio", 2.0),
    burst_top2_share: getNum("cfg-burst-share", 60) / 100
  };

  try {
    const res = await apiWrite("/api/pipeline/config", { body: JSON.stringify(payload) });
    const body = await res.json();
    if (!res.ok) throw new Error(body.error || `HTTP ${res.status}`);
    const updated = body.config;
    state.pipeline.config = updated;
    updatePipelineLegend(updated);
    closeThresholdModal();
    showToast("✓ Pipeline thresholds updated & applied!");
    await loadPipelineData(state.currentSegment);
  } catch (err) {
    alert("Failed to save thresholds: " + err.message);
  }
}

async function resetThresholdsToDefault() {
  if (!confirm("Reset all pipeline thresholds and floors to Traya QA Spec defaults?")) return;
  try {
    const res = await apiWrite("/api/pipeline/config/reset");
    const body = await res.json();
    if (!res.ok) throw new Error(body.error || `HTTP ${res.status}`);
    const defCfg = body.config;
    state.pipeline.config = defCfg;
    updatePipelineLegend(defCfg);
    openThresholdModal();
    showToast("✓ Reset to Traya QA Spec defaults!");
    await loadPipelineData(state.currentSegment);
  } catch (err) {
    alert("Failed to reset: " + err.message);
  }
}

async function loadPipelineData(segmentId) {
  if (!segmentId) segmentId = state.currentSegment;
  const tbodyStatus = document.getElementById("pipeline-param-status-body");
  if (tbodyStatus) {
    tbodyStatus.innerHTML = `<tr><td colspan="14" class="text-center py-12 text-slate-400"><div class="flex flex-col items-center gap-2"><i data-lucide="loader" class="w-5 h-5 animate-spin text-[#0F172A]"></i><span>Computing weekly and monthly metrics according to Traya QA Spec...</span></div></td></tr>`;
    if (window.lucide) window.lucide.createIcons();
  }

  try {
    if (!state.pipeline.config) await loadPipelineConfig();
    const res = await api(`/api/pipeline/data?segment=${encodeURIComponent(segmentId)}`);
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    const data = await res.json();
    state.pipeline.data = data;
    renderPipelineView(data);
  } catch (err) {
    console.error("Pipeline data fetch error:", err);
    if (tbodyStatus) {
      tbodyStatus.innerHTML = `<tr><td colspan="14" class="text-center py-8 text-rose-500 font-semibold">Failed to compute pipeline data: ${esc(err.message)}</td></tr>`;
    }
  }
}

function renderPipelineView(data) {
  if (!data) return;

  // 1. Render Status Tiles
  const statusTilesContainer = document.getElementById("pipeline-status-tiles");
  if (statusTilesContainer) {
    const counts = {
      "Chronic": 0,
      "Regressing": 0,
      "Intermittent": 0,
      "Improving": 0,
      "Stable": 0,
      "Over-corrected": 0,
      "Low sample": 0
    };
    (data.param_status || []).forEach(p => {
      if (counts[p.overall_status] !== undefined) counts[p.overall_status]++;
      else counts["Low sample"]++;
    });

    const tileConfigs = [
      { key: "Chronic", bg: "bg-rose-50", border: "border-rose-200", text: "text-rose-700", desc: "Flagged in all judged" },
      { key: "Regressing", bg: "bg-amber-50", border: "border-amber-200", text: "text-amber-700", desc: "Latest month flagged" },
      { key: "Intermittent", bg: "bg-purple-50", border: "border-purple-200", text: "text-purple-700", desc: "Sporadic failures" },
      { key: "Improving", bg: "bg-sky-50", border: "border-sky-200", text: "text-sky-700", desc: "Clean in latest" },
      { key: "Stable", bg: "bg-emerald-50", border: "border-emerald-200", text: "text-emerald-700", desc: "Clean across all" },
      { key: "Over-corrected", bg: "bg-indigo-50", border: "border-indigo-200", text: "text-indigo-700", desc: "Recall ↑, Spec ↓↓" },
      { key: "Low sample", bg: "bg-slate-50", border: "border-slate-200", text: "text-slate-600", desc: "Below volume floor" }
    ];

    statusTilesContainer.innerHTML = tileConfigs.map(c => `
      <div class="${c.bg} border ${c.border} rounded-xl p-3 flex flex-col justify-between">
        <div>
          <span class="text-[11px] font-bold uppercase tracking-wider ${c.text}">${c.key}</span>
          <div class="text-xl font-extrabold text-slate-900 mt-1">${counts[c.key]}</div>
        </div>
        <p class="text-[11px] text-slate-500 mt-1 font-medium">${c.desc}</p>
      </div>
    `).join("");
  }

  // 2. Render Parameter Status Table
  renderParamStatusTable(data.param_status);

  // 3. Render Weekly Table
  renderWeeklyTable(data.agg_week);

  // 4. Render Failures Table
  renderFailuresTable(data.failures);

  // 5. Render All Weeks Table
  renderAllWeeksTable(data.repetitive_all_weeks);

  // 6. Render Data Quality Panel
  renderQualityPanel(data.fact_verdicts_sample, data.cleaning_report);

  if (window.lucide) window.lucide.createIcons();
}

function getPipelineStatusBadge(status) {
  if (!status) return `<span class="text-slate-400 text-xs">-</span>`;
  const s = String(status).toLowerCase();
  if (s === "chronic") return `<span class="px-2 py-0.5 rounded text-[11px] font-bold bg-rose-100 text-rose-800 border border-rose-300 whitespace-nowrap">Chronic</span>`;
  if (s === "regressing") return `<span class="px-2 py-0.5 rounded text-[11px] font-bold bg-amber-100 text-amber-800 border border-amber-300 whitespace-nowrap">Regressing</span>`;
  if (s === "intermittent") return `<span class="px-2 py-0.5 rounded text-[11px] font-bold bg-purple-100 text-purple-800 border border-purple-300 whitespace-nowrap">Intermittent</span>`;
  if (s === "improving") return `<span class="px-2 py-0.5 rounded text-[11px] font-bold bg-sky-100 text-sky-800 border border-sky-300 whitespace-nowrap">Improving</span>`;
  if (s === "stable") return `<span class="px-2 py-0.5 rounded text-[11px] font-bold bg-emerald-100 text-emerald-800 border border-emerald-300 whitespace-nowrap">Stable</span>`;
  if (s === "over-corrected") return `<span class="px-2 py-0.5 rounded text-[11px] font-bold bg-indigo-100 text-indigo-800 border border-indigo-300 whitespace-nowrap">Over-corrected</span>`;
  return `<span class="px-2 py-0.5 rounded text-[11px] font-medium bg-slate-100 text-slate-600 border border-slate-200 whitespace-nowrap">${esc(status)}</span>`;
}

function formatPipelineRate(val, isFlag, isJudged) {
  if (val === null || val === undefined || val === "" || isJudged === 0 || isJudged === false) {
    const display = (val !== null && val !== undefined && val !== "") ? (typeof val === 'number' ? (val * 100).toFixed(1) + '%' : val) : '-';
    return `<span class="text-slate-400 bg-slate-50 px-1.5 py-0.5 rounded text-xs font-mono">${esc(display)}</span>`;
  }
  const pct = typeof val === 'number' ? (val * 100).toFixed(1) + '%' : val;
  if (isFlag === 1 || isFlag === true) {
    return `<span class="px-1.5 py-0.5 rounded text-xs font-bold bg-rose-100 text-rose-800 border border-rose-300 font-mono">${pct}</span>`;
  }
  return `<span class="px-1.5 py-0.5 rounded text-xs font-bold bg-emerald-50 text-emerald-700 border border-emerald-200 font-mono">${pct}</span>`;
}

// Months shown in the status table come from the server (rolling window, year aware)
function pipelineMonths() {
  const d = state.pipeline.data;
  return d && Array.isArray(d.configured_months) ? d.configured_months : [];
}

function renderParamStatusHeader() {
  const head = document.getElementById("pipeline-param-status-head");
  if (!head) return;
  const fixed = ["Weeks Flagged", "False Fails", "False Passes", "Recall Status", "Spec Status", "Overall Status"];
  head.innerHTML = `
    <th class="py-3 px-3.5 sticky left-0 bg-slate-50 z-10 min-w-[180px] max-w-[260px] shadow-[2px_0_4px_-2px_rgba(0,0,0,0.06)]">Parameter</th>
    ${pipelineMonths().map(m => `<th class="py-3 px-2 text-center whitespace-nowrap">${esc(m.label)} Recall</th><th class="py-3 px-2 text-center whitespace-nowrap">${esc(m.label)} Spec</th>`).join("")}
    ${fixed.map(h => `<th class="py-3 px-2 text-center whitespace-nowrap">${h}</th>`).join("")}
    <th class="py-3 px-3 min-w-[220px]">Recommended Action</th>`;
}

function renderParamStatusTable(paramStatusList) {
  const tbody = document.getElementById("pipeline-param-status-body");
  if (!tbody) return;
  renderParamStatusHeader();
  if (!paramStatusList || paramStatusList.length === 0) {
    tbody.innerHTML = `<tr><td colspan="14" class="text-center py-8 text-slate-400">No parameter status data available.</td></tr>`;
    return;
  }

  tbody.innerHTML = paramStatusList.map(p => {
    const actionText = p.action || "";
    return `
      <tr class="hover:bg-slate-50/60 transition pipeline-row" data-param="${esc(p.param.toLowerCase())}">
        <td class="py-2.5 px-3.5 sticky left-0 bg-white font-bold text-slate-900 border-r border-slate-100 min-w-[180px] max-w-[260px] shadow-[2px_0_4px_-2px_rgba(0,0,0,0.06)]">${esc(p.param)}</td>
        ${pipelineMonths().map(m => `
        <td class="py-2 px-2 text-center">${formatPipelineRate(p[`${m.key}_recall`], p[`${m.key}_recall_flag`], p[`${m.key}_recall_judged`])}</td>
        <td class="py-2 px-2 text-center">${formatPipelineRate(p[`${m.key}_specificity`], p[`${m.key}_specificity_flag`], p[`${m.key}_specificity_judged`])}</td>`).join("")}
        <td class="py-2 px-2 text-center font-bold text-slate-800">${p.weeks_below || 0}</td>
        <td class="py-2 px-2 text-center text-rose-600 font-bold font-mono">${p.false_fails || 0}</td>
        <td class="py-2 px-2 text-center text-amber-600 font-bold font-mono">${p.false_passes || 0}</td>
        <td class="py-2 px-2.5 text-center">${getPipelineStatusBadge(p.recall_status)}</td>
        <td class="py-2 px-2.5 text-center">${getPipelineStatusBadge(p.specificity_status)}</td>
        <td class="py-2 px-2.5 text-center">${getPipelineStatusBadge(p.overall_status)}</td>
        <td class="py-2 px-3 text-xs text-slate-600">${esc(actionText)}</td>
      </tr>
    `;
  }).join("");
}

function renderWeeklyTable(weeklyList) {
  const tbody = document.getElementById("pipeline-weekly-body");
  if (!tbody) return;
  if (!weeklyList || weeklyList.length === 0) {
    tbody.innerHTML = `<tr><td colspan="12" class="text-center py-8 text-slate-400">No weekly aggregation data available.</td></tr>`;
    return;
  }

  tbody.innerHTML = weeklyList.map(w => {
    const isRecallFlag = w.recall_flag === 1 || w.recall_flag === true;
    const isSpecFlag = w.specificity_flag === 1 || w.specificity_flag === true;
    const isRecallJudged = w.recall_judged === 1 || w.recall_judged === true;
    const isSpecJudged = w.specificity_judged === 1 || w.specificity_judged === true;

    return `
      <tr class="hover:bg-slate-50/60 transition pipeline-row" data-param="${esc(w.param.toLowerCase())}">
        <td class="py-2.5 px-3.5 sticky left-0 bg-white font-bold text-slate-900 border-r border-slate-100 min-w-[180px] max-w-[260px] shadow-[2px_0_4px_-2px_rgba(0,0,0,0.06)]">${esc(w.param)}</td>
        <td class="py-2 px-2 font-medium text-slate-700">${esc(w.month_label)}</td>
        <td class="py-2 px-2 font-bold text-slate-800">${esc(w.week_of_month)}</td>
        <td class="py-2 px-2 text-center font-mono text-emerald-700 font-semibold">${w.true_pass}</td>
        <td class="py-2 px-2 text-center font-mono text-rose-600 font-semibold">${w.false_fail}</td>
        <td class="py-2 px-2 text-center font-mono text-emerald-700 font-semibold">${w.true_fail}</td>
        <td class="py-2 px-2 text-center font-mono text-amber-600 font-semibold">${w.false_pass}</td>
        <td class="py-2 px-2.5 text-center">${formatPipelineRate(w.recall, isRecallFlag, isRecallJudged)}</td>
        <td class="py-2 px-2.5 text-center">${formatPipelineRate(w.specificity, isSpecFlag, isSpecJudged)}</td>
        <td class="py-2 px-2 text-center text-[11px] text-slate-500 font-medium">P:${isRecallJudged ? 'Y' : 'N'} | F:${isSpecJudged ? 'Y' : 'N'}</td>
        <td class="py-2 px-2 text-center">
          ${isRecallFlag ? '<span class="px-1.5 py-0.5 rounded text-[11px] font-bold bg-rose-100 text-rose-700 border border-rose-300">FLAG</span>' : (isRecallJudged ? '<span class="text-emerald-600 font-semibold text-[11px]">PASS</span>' : '<span class="text-slate-400 text-[11px]">-</span>')}
        </td>
        <td class="py-2 px-2 text-center">
          ${isSpecFlag ? '<span class="px-1.5 py-0.5 rounded text-[11px] font-bold bg-rose-100 text-rose-700 border border-rose-300">FLAG</span>' : (isSpecJudged ? '<span class="text-emerald-600 font-semibold text-[11px]">PASS</span>' : '<span class="text-slate-400 text-[11px]">-</span>')}
        </td>
      </tr>
    `;
  }).join("");
}

function filterFailuresMetric(metric) {
  state.pipeline.failureFilter = metric;
  const buttons = {
    "All": document.getElementById("btn-fail-all"),
    "Recall": document.getElementById("btn-fail-recall"),
    "Specificity": document.getElementById("btn-fail-spec")
  };
  Object.keys(buttons).forEach(k => {
    const b = buttons[k];
    if (b) {
      if (k === metric) {
        b.className = "px-2.5 py-1 rounded-lg border border-slate-200 bg-white font-bold text-slate-800 shadow-xs";
      } else {
        b.className = "px-2.5 py-1 rounded-lg border border-transparent hover:bg-slate-100 font-medium text-slate-600";
      }
    }
  });

  if (state.pipeline.data && state.pipeline.data.failures) {
    renderFailuresTable(state.pipeline.data.failures);
  }
}

function renderFailuresTable(failuresList) {
  const tbody = document.getElementById("pipeline-failures-body");
  const badgeCount = document.getElementById("badge-failures-count");
  if (!tbody) return;

  let filtered = failuresList || [];
  if (state.pipeline.failureFilter && state.pipeline.failureFilter !== "All") {
    filtered = filtered.filter(f => f.metric === state.pipeline.failureFilter);
  }

  if (badgeCount) badgeCount.innerText = (failuresList || []).length;

  if (filtered.length === 0) {
    tbody.innerHTML = `<tr><td colspan="8" class="text-center py-8 text-slate-400">No repetitive failures detected matching criteria.</td></tr>`;
    return;
  }

  tbody.innerHTML = filtered.map(f => {
    let statusClass = "bg-slate-100 text-slate-600 border-slate-200";
    if (f.status === "Ongoing, worsening") statusClass = "bg-rose-100 text-rose-800 border-rose-300 font-bold";
    else if (f.status === "Ongoing") statusClass = "bg-amber-100 text-amber-800 border-amber-300 font-bold";
    else if (f.status === "Resolved") statusClass = "bg-emerald-100 text-emerald-800 border-emerald-300 font-bold";

    return `
      <tr class="hover:bg-slate-50/60 transition pipeline-row" data-param="${esc(f.param.toLowerCase())}">
        <td class="py-2.5 px-3 sticky left-0 bg-white font-bold text-slate-900 border-r border-slate-100 min-w-[160px] max-w-[220px] shadow-[2px_0_4px_-2px_rgba(0,0,0,0.06)]">${esc(f.param)}</td>
        <td class="py-2 px-2 font-bold whitespace-nowrap ${f.metric === 'Recall' ? 'text-indigo-600' : 'text-amber-600'}">${esc(f.metric)}</td>
        <td class="py-2 px-2 whitespace-nowrap"><span class="px-2 py-0.5 rounded text-[11px] border whitespace-nowrap ${statusClass}">${esc(f.status)}</span></td>
        <td class="py-2 px-2 text-center font-bold text-slate-800">${f.weeks_below}</td>
        <td class="py-2 px-2 text-center font-mono font-bold text-rose-600">${f.errors}</td>
        <td class="py-2 px-3 text-xs text-slate-700">${esc(f.reason)}</td>
        <td class="py-2 px-3 text-xs text-slate-600">${esc(f.observation || '-')}</td>
        <td class="py-2 px-3 text-xs font-medium text-indigo-900">${esc(f.next_step)}</td>
      </tr>
    `;
  }).join("");
}

function renderAllWeeksTable(allWeeksList) {
  const tbody = document.getElementById("pipeline-allweeks-body");
  if (!tbody) return;
  if (!allWeeksList || allWeeksList.length === 0) {
    tbody.innerHTML = `<tr><td colspan="7" class="text-center py-8 text-slate-400">No parameters failed every judged week in a month.</td></tr>`;
    return;
  }

  tbody.innerHTML = allWeeksList.map(a => `
      <tr class="hover:bg-slate-50/60 transition pipeline-row" data-param="${esc(a.param.toLowerCase())}">
        <td class="py-2.5 px-3.5 sticky left-0 bg-white font-bold text-slate-900 border-r border-slate-100 min-w-[180px] max-w-[260px] shadow-[2px_0_4px_-2px_rgba(0,0,0,0.06)]">${esc(a.param)}</td>
      <td class="py-2 px-2 font-bold text-slate-800">${esc(a.month_label)}</td>
      <td class="py-2 px-2 font-bold ${a.metric === 'Recall' ? 'text-indigo-600' : 'text-amber-600'}">${esc(a.metric)}</td>
      <td class="py-2 px-2 text-center font-bold text-rose-600">${a.weeks_below}</td>
      <td class="py-2 px-2 text-center font-bold text-slate-700">${a.weeks_judged}</td>
      <td class="py-2 px-2 text-center font-mono font-bold text-slate-900">${typeof a.month_rate === 'number' ? a.month_rate.toFixed(1) + '%' : a.month_rate}</td>
      <td class="py-2 px-2 text-center font-mono font-bold text-rose-600">${a.errors}</td>
    </tr>
  `).join("");
}

function renderQualityPanel(factVerdicts, cleaningReport) {
  const containerCards = document.getElementById("pipeline-quality-cards");
  const unmappedContainer = document.getElementById("pipeline-unmapped-list");

  const rep = cleaningReport || {};
  const fv = factVerdicts || {};
  const verdictsWritten = rep.verdictCellsWritten || fv.verdicts_written || 0;
  const rowsKept = rep.rowsKept || fv.rows_kept || 0;
  const rowsDropped = rep.rowsDroppedNoDate || fv.rows_dropped_no_date || 0;
  const paramsCount = rep.parametersCount || fv.parameters_found || (state.pipeline.data ? (state.pipeline.data.param_status || []).length : 0);
  const dupCalls = rep.duplicateCallIds || fv.duplicate_call_ids || 0;
  const paramsNoManual = (rep.parametersWithoutManual || fv.parameters_without_manual || []).length;
  const rowsPerM = rep.rowsPerMonth || fv.rows_per_month || {};
  const unmapped = rep.unmappedValues || fv.unmapped_values || {};

  if (containerCards) {
    containerCards.innerHTML = `
      <div class="bg-white p-4 rounded-xl border border-slate-200 shadow-xs">
        <span class="text-[11px] font-bold uppercase text-slate-400">Data Coverage & Volumes</span>
        <div class="text-2xl font-bold text-slate-900 mt-1">${verdictsWritten.toLocaleString()}</div>
        <p class="text-xs text-slate-500 mt-1">Verdict cells extracted & normalized (P, F, N)</p>
        <div class="mt-3 pt-3 border-t border-slate-100 flex items-center justify-between text-xs text-slate-600">
          <span>Total Rows Kept: <strong>${rowsKept.toLocaleString()}</strong></span>
          <span>Rows without a readable date: <strong class="text-rose-600">${rowsDropped}</strong></span>
        </div>
      </div>

      <div class="bg-white p-4 rounded-xl border border-slate-200 shadow-xs">
        <span class="text-[11px] font-bold uppercase text-slate-400">Parameters Audited</span>
        <div class="text-2xl font-bold text-slate-900 mt-1">${paramsCount}</div>
        <p class="text-xs text-slate-500 mt-1">Unique audit evaluation parameters configured</p>
        <div class="mt-3 pt-3 border-t border-slate-100 flex items-center justify-between text-xs text-slate-600">
          <span>Duplicate Call IDs: <strong>${dupCalls}</strong></span>
          <span>Missing Manual Column: <strong class="text-amber-600">${paramsNoManual}</strong></span>
        </div>
      </div>

      <div class="bg-white p-4 rounded-xl border border-slate-200 shadow-xs">
        <span class="text-[11px] font-bold uppercase text-slate-400">Monthly Volume Distribution</span>
        <div class="space-y-1.5 mt-2">
          ${Object.entries(rowsPerM).map(([mRaw, cnt]) => { const m = esc(mRaw); return `
            <div class="flex items-center justify-between text-xs">
              <span class="font-semibold text-slate-700">${m}</span>
              <span class="font-mono font-bold text-slate-900">${cnt.toLocaleString()} rows</span>
            </div>
          `; }).join("") || '<span class="text-xs text-slate-400">No monthly distribution available</span>'}
        </div>
      </div>
    `;
  }

  if (unmappedContainer) {
    const entries = Object.entries(unmapped);
    if (entries.length === 0) {
      unmappedContainer.innerHTML = `<span class="text-xs text-slate-400">All verdict cells cleanly mapped to P, F, or N. Zero unmapped text values!</span>`;
    } else {
      unmappedContainer.innerHTML = entries.map(([txt, count]) => `
        <span class="px-2.5 py-1 rounded-lg text-xs font-mono font-medium bg-slate-100 text-slate-700 border border-slate-200 flex items-center gap-1.5">
          <span>"${esc(txt)}"</span>
          <span class="px-1.5 py-0.2 rounded-full bg-slate-200 text-slate-800 text-[11px] font-bold">${count}</span>
        </span>
      `).join("");
    }
  }
}

function filterPipelineTables(query) {
  state.pipeline.searchQuery = (query || "").toLowerCase().trim();
  const rows = document.querySelectorAll(".pipeline-row");
  rows.forEach(r => {
    const p = r.getAttribute("data-param") || "";
    if (!state.pipeline.searchQuery || p.includes(state.pipeline.searchQuery)) {
      r.classList.remove("hidden");
    } else {
      r.classList.add("hidden");
    }
  });
}

function exportPipelineCSV() {
  if (!state.pipeline.data) {
    alert("No pipeline data loaded to export.");
    return;
  }
  const tab = state.pipeline.currentSubTab;
  let rows = [];
  let filename = `${state.currentSegment}_qa_pipeline_${tab}.csv`;

  if (tab === "status") {
    const months = pipelineMonths();
    const pctCell = v => (v !== null && v !== undefined ? (v * 100).toFixed(1) + "%" : "-");
    rows.push(["Parameter", ...months.flatMap(m => [`${m.label} Recall`, `${m.label} Spec`]), "Weeks Flagged", "False Fails", "False Passes", "Recall Status", "Spec Status", "Overall Status", "Recommended Action"]);
    (state.pipeline.data.param_status || []).forEach(p => {
      rows.push([
        p.param,
        ...months.flatMap(m => [pctCell(p[`${m.key}_recall`]), pctCell(p[`${m.key}_specificity`])]),
        p.weeks_below || 0,
        p.false_fails || 0,
        p.false_passes || 0,
        p.recall_status,
        p.specificity_status,
        p.overall_status,
        p.action || ""
      ]);
    });
  } else if (tab === "weekly") {
    rows.push(["Parameter", "Month", "Week", "True Pass", "False Fail", "True Fail", "False Pass", "Recall", "Specificity", "Judged Recall", "Judged Spec", "Recall Flag", "Spec Flag"]);
    (state.pipeline.data.agg_week || []).forEach(w => {
      rows.push([
        w.param,
        w.month_label,
        w.week_of_month,
        w.true_pass,
        w.false_fail,
        w.true_fail,
        w.false_pass,
        w.recall !== null && w.recall !== undefined ? (w.recall * 100).toFixed(1) + "%" : "-",
        w.specificity !== null && w.specificity !== undefined ? (w.specificity * 100).toFixed(1) + "%" : "-",
        w.recall_judged ? "Yes" : "No",
        w.specificity_judged ? "Yes" : "No",
        w.recall_flag ? "FLAGGED" : "Clean",
        w.specificity_flag ? "FLAGGED" : "Clean"
      ]);
    });
  } else if (tab === "failures") {
    rows.push(["Parameter", "Metric", "Failure Status", "Weeks Below", "Dispute Errors", "Mismatch Reason", "Observation", "Next Step"]);
    (state.pipeline.data.failures || []).forEach(f => {
      rows.push([
        f.param,
        f.metric,
        f.status,
        f.weeks_below,
        f.errors,
        f.reason,
        f.observation,
        f.next_step
      ]);
    });
  } else if (tab === "allweeks") {
    rows.push(["Parameter", "Month", "Metric", "Weeks Below", "Weeks Judged", "Month Rate", "Dispute Errors"]);
    (state.pipeline.data.repetitive_all_weeks || []).forEach(a => {
      rows.push([
        a.param,
        a.month_label,
        a.metric,
        a.weeks_below,
        a.weeks_judged,
        typeof a.month_rate === 'number' ? a.month_rate.toFixed(1) + '%' : a.month_rate,
        a.errors
      ]);
    });
  } else {
    rows.push(["Metric", "Value"]);
    const q = state.pipeline.data.fact_verdicts_sample || {};
    rows.push(["Verdicts Written", q.verdicts_written]);
    rows.push(["Rows Kept", q.rows_kept]);
    rows.push(["Rows Dropped No Date", q.rows_dropped_no_date]);
    rows.push(["Parameters Found", q.parameters_found]);
  }

  const csvContent = "data:text/csv;charset=utf-8," + rows.map(e => e.map(cell => `"${String(cell || '').replace(/"/g, '""')}"`).join(",")).join("\n");
  const encodedUri = encodeURI(csvContent);
  const link = document.createElement("a");
  link.setAttribute("href", encodedUri);
  link.setAttribute("download", filename);
  document.body.appendChild(link);
  link.click();
  document.body.removeChild(link);
}

