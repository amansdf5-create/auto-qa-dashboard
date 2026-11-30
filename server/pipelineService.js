const fs = require("fs");
const path = require("path");
const XLSX = require("xlsx");

const CONFIG_FILE = path.join(__dirname, "pipeline_config.json");

const DEFAULT_CONFIG = {
  recall_threshold: 0.90,              // 90%
  specificity_threshold: 0.80,         // 80%
  tolerance_pp: 0.02,                  // 2pp -> flag line = 88% recall, 78% specificity
  week_floor_pass_side: 10,            // judged week on recall if pass_side >= 10
  week_floor_fail_side: 5,             // judged week on specificity if fail_side >= 5
  base_floor_pass_side: 30,            // Low sample if pass_side across all months < 30
  base_floor_fail_side: 15,            // Low sample if fail_side across all months < 15
  repetitive_min_red_weeks: 2,         // Flagged in >= 2 judged weeks
  repetitive_min_red_months: 2,        // or >= 2 judged months
  all_weeks_min_judged: 3,             // Needs >= 3 judged weeks in the month
  worsening_drop_pp: 0.03,             // Latest month >= 3pp below month before
  over_corrected_recall_gain_pp: 0.05, // Recall up >= 5pp
  over_corrected_specificity_drop_pp: 0.20, // Specificity down >= 20pp
  auditor_flag_min_errors: 15,
  auditor_flag_share: 0.40,
  auditor_flag_ratio: 2.0,
  burst_top2_share: 0.60
};

const DEFAULT_MONTHS = [
  { num: 9, label: "Sep" },
  { num: 10, label: "Oct" },
  { num: 11, label: "Nov" }
];

class PipelineService {
  constructor(dataService) {
    this.dataService = dataService;
    this.config = this.loadConfig();
  }

  loadConfig() {
    try {
      if (fs.existsSync(CONFIG_FILE)) {
        const raw = JSON.parse(fs.readFileSync(CONFIG_FILE, "utf-8"));
        return { ...DEFAULT_CONFIG, ...raw };
      }
    } catch (e) {
      console.error("[Pipeline] Error loading config:", e.message);
    }
    return { ...DEFAULT_CONFIG };
  }

  saveConfig(newConfig) {
    try {
      this.config = { ...this.config, ...newConfig };
      fs.writeFileSync(CONFIG_FILE, JSON.stringify(this.config, null, 2), "utf-8");
      return { success: true, config: this.config };
    } catch (e) {
      console.error("[Pipeline] Error saving config:", e.message);
      throw e;
    }
  }

  resetConfig() {
    this.config = { ...DEFAULT_CONFIG };
    try {
      if (fs.existsSync(CONFIG_FILE)) {
        fs.unlinkSync(CONFIG_FILE);
      }
    } catch (e) {}
    return { success: true, config: this.config };
  }

  // Verdict normalisation according to Section 3.1
  normalizeVerdict(raw) {
    if (raw === undefined || raw === null) return { clean: "", raw: "" };
    const rawStr = String(raw).trim();
    if (!rawStr) return { clean: "", raw: "" };

    // Drop anything from first '(' onwards
    let s = rawStr.toLowerCase();
    if (s.includes("(")) {
      s = s.split("(")[0].trim();
    }
    // Strip special punctuation
    s = s.replace(/[^a-z0-9\/\s\-]/g, "").trim();

    // Pass match: p followed by two or more of a, s, e; or lone p
    if (/^p[ase]{2,}|^p$/i.test(s) || s === "pass" || s === "paas" || s === "psss" || s === "pss" || s === "paaa" || s === "passssss" || s === "p-ass") {
      return { clean: "P", raw: rawStr };
    }
    // Fail match: f followed by 1 to 5 of a, i, s, l
    if (/^f[aisl]{1,5}$/i.test(s) || s === "fail" || s === "fai" || s === "faill" || s === "fial" || s === "fall" || s === "fal" || s === "fsil" || s === "faiil") {
      return { clean: "F", raw: rawStr };
    }
    // NA match: na, naa, n/a, n a, ma, n
    if (/^(na|naa|n\/a|n\s+a|ma|n)$/i.test(s)) {
      return { clean: "N", raw: rawStr };
    }

    return { clean: "", raw: rawStr };
  }

  // Date parsing according to Section 3.2
  parseAuditDate(rawDate) {
    if (!rawDate) return null;
    if (rawDate instanceof Date) {
      const adj = new Date(rawDate.getTime() + 12 * 3600 * 1000);
      const yyyy = adj.getUTCFullYear();
      const mm = adj.getUTCMonth() + 1;
      const dd = adj.getUTCDate();
      return {
        iso: `${yyyy}-${String(mm).padStart(2, "0")}-${String(dd).padStart(2, "0")}`,
        day: dd,
        month: mm,
        year: yyyy
      };
    }

    // Serial date
    if (typeof rawDate === "number" || (!isNaN(rawDate) && !isNaN(parseFloat(rawDate)))) {
      const num = parseFloat(rawDate);
      if (num > 30000 && num < 60000) {
        const date = new Date((num - 25569) * 86400 * 1000 + 12 * 3600 * 1000);
        const yyyy = date.getUTCFullYear();
        const mm = date.getUTCMonth() + 1;
        const dd = date.getUTCDate();
        return {
          iso: `${yyyy}-${String(mm).padStart(2, "0")}-${String(dd).padStart(2, "0")}`,
          day: dd,
          month: mm,
          year: yyyy
        };
      }
    }

    let str = String(rawDate).trim().replace(/^[^0-9a-zA-Z]+/, "");
    str = str.replace(/^[a-zA-Z\s]+(?=\d{1,2}[\/\-\.])/, ""); // strip stray leading 'v'

    // dd/mm/yyyy or dd-mm-yyyy
    const dmy = str.match(/^(\d{1,2})[\/\-\.](\d{1,2})[\/\-\.](\d{2,4})$/);
    if (dmy) {
      let y = parseInt(dmy[3], 10);
      if (y < 100) y += 2000;
      const m = parseInt(dmy[2], 10);
      const d = parseInt(dmy[1], 10);
      return {
        iso: `${y}-${String(m).padStart(2, "0")}-${String(d).padStart(2, "0")}`,
        day: d,
        month: m,
        year: y
      };
    }

    // Text dates like 27th aug, 3RD SEPT, 26 sept
    const textMatch = str.toLowerCase().match(/^(\d{1,2})(?:st|nd|rd|th)?\s+([a-z]+)(?:\s+(\d{4}))?$/);
    if (textMatch) {
      const d = parseInt(textMatch[1], 10);
      const mStr = textMatch[2].substring(0, 3);
      const months = { jan: 1, feb: 2, mar: 3, apr: 4, may: 5, jun: 6, jul: 7, aug: 8, sep: 9, oct: 10, nov: 11, dec: 12 };
      const m = months[mStr] || 9;
      const y = textMatch[3] ? parseInt(textMatch[3], 10) : 2026;
      return {
        iso: `${y}-${String(m).padStart(2, "0")}-${String(d).padStart(2, "0")}`,
        day: d,
        month: m,
        year: y
      };
    }

    return null;
  }

  // Week of month: 1..7=W1, 8..14=W2, 15..21=W3, 22..end=W4
  getWeekOfMonth(day) {
    if (day <= 7) return "Week 1";
    if (day <= 14) return "Week 2";
    if (day <= 21) return "Week 3";
    return "Week 4";
  }

  // Run pipeline for a segment or all segments
  runPipeline(segmentId = "pc-male", overrideConfig = null, configuredMonths = DEFAULT_MONTHS) {
    const config = overrideConfig ? { ...this.config, ...overrideConfig } : this.config;
    const seg = this.dataService.segments.get(segmentId);
    if (!seg) {
      throw new Error(`Segment "${segmentId}" not found`);
    }

    // Resolve underlying worksheet with cross-platform path resolution
    const sheetName = seg.sheetName;
    const fileName = seg.filePath ? seg.filePath.split(/[/\\]/).pop() : "crm_audit_o1_to_o4.xlsx";
    const filePath = path.join(__dirname, "..", "downloads", fileName);

    let wb = null;
    if (filePath && fs.existsSync(filePath)) {
      wb = XLSX.readFile(filePath, {
        sheets: [sheetName],
        cellFormula: false,
        cellHTML: false,
        cellStyles: false,
        sheetStubs: false,
        bookDeps: false,
        bookFiles: false,
        bookVBA: false
      });
    }
    const ws = wb ? wb.Sheets[sheetName] : null;

    if (!ws) {
      throw new Error(`Worksheet "${sheetName}" not found in ${filePath}`);
    }

    const raw = XLSX.utils.sheet_to_json(ws, { header: 1, defval: "" });
    if (raw.length < 3) {
      throw new Error(`Sheet "${sheetName}" has insufficient rows`);
    }

    const r0 = raw[0] || [];
    const r1 = raw[1] || [];

    // Identify header columns
    let dateCol = -1, callIdCol = -1, qaCol = -1;
    for (let c = 0; c < Math.min(15, r0.length); c++) {
      const h0 = String(r0[c] || "").trim().toLowerCase();
      if (callIdCol === -1 && (h0 === "call id" || h0.includes("call") && h0.includes("id"))) callIdCol = c;
      if (dateCol === -1 && (h0 === "date" || /\bdate\b/i.test(h0))) dateCol = c;
      if (qaCol === -1 && (h0.includes("qa") || h0.includes("auditor"))) qaCol = c;
    }
    for (let c = 0; c < Math.min(15, r1.length); c++) {
      const h1 = String(r1[c] || "").trim().toLowerCase();
      if (dateCol === -1 && (h1 === "date" || /\bdate\b/i.test(h1))) dateCol = c;
      if (callIdCol === -1 && (h1 === "call id" || h1.includes("call") && h1.includes("id"))) callIdCol = c;
      if (qaCol === -1 && (h1.includes("qa") || h1.includes("auditor"))) qaCol = c;
    }

    // Fallbacks
    if (dateCol === -1) dateCol = 0;
    if (callIdCol === -1) callIdCol = 2;
    if (qaCol === -1) qaCol = 1;

    // Detect parameters
    const parameters = [];
    const missingManualParams = [];
    for (let c = 0; c < r0.length; c++) {
      const cell0 = String(r0[c] || "").trim();
      if (!cell0) continue;
      const lower0 = cell0.toLowerCase();
      if (["sr. no", "sr . no", "sl no", "slno", "s no.", "date", "call id", "qa name", "aht", "status", "parameters"].includes(lower0)) continue;
      if (lower0.includes("reasoning") || lower0.includes("outcome is invalid")) continue;

      let autoCol = -1, manualCol = -1;
      for (let sc = c; sc <= c + 3 && sc < r1.length; sc++) {
        const h1 = String(r1[sc] || "").toLowerCase();
        if (autoCol === -1 && h1.includes("auto") && h1.includes("qa")) autoCol = sc;
        if (manualCol === -1 && h1.includes("manual") && h1.includes("qa")) manualCol = sc;
      }

      if (autoCol !== -1 && manualCol !== -1) {
        parameters.push({ name: cell0, autoCol, manualCol });
      } else {
        missingManualParams.push(cell0);
      }
    }

    // Month map
    const monthMap = new Map();
    configuredMonths.forEach(m => monthMap.set(m.num, m.label));

    // Data cleaning (Step 1)
    const factVerdicts = [];
    const cleaningReport = {
      parametersCount: parameters.length,
      parametersWithoutManual: missingManualParams,
      rowsKept: 0,
      rowsDroppedNoDate: 0,
      droppedSamples: [],
      unmappedValues: {},
      duplicateCallIds: 0,
      rowsPerMonth: {},
      verdictCellsWritten: 0
    };

    const callIdSeen = new Set();
    const distinctCalls = new Set();

    for (let r = 2; r < raw.length; r++) {
      const row = raw[r];
      if (!row || row.length === 0) continue;

      const rawCallId = String(row[callIdCol] || "").trim();
      const rawDate = row[dateCol];
      const auditor = String(row[qaCol] || "Unassigned").trim();

      // Check if row has any P, F, N verdict
      let rowHasVerdict = false;
      for (const p of parameters) {
        const aVal = String(row[p.autoCol] || "").trim();
        const mVal = String(row[p.manualCol] || "").trim();
        if (aVal || mVal) {
          rowHasVerdict = true;
          break;
        }
      }

      if (!rowHasVerdict && !rawCallId) continue; // Skip empty template rows

      const dateObj = this.parseAuditDate(rawDate);
      if (!dateObj) {
        if (rowHasVerdict) {
          cleaningReport.rowsDroppedNoDate++;
          if (cleaningReport.droppedSamples.length < 5) {
            cleaningReport.droppedSamples.push({ row: r + 1, rawDate: String(rawDate), callId: rawCallId });
          }
        }
        continue;
      }

      // Check duplicate call ID
      if (rawCallId) {
        if (callIdSeen.has(rawCallId)) {
          cleaningReport.duplicateCallIds++;
        } else {
          callIdSeen.add(rawCallId);
        }
        distinctCalls.add(`${dateObj.iso}_${rawCallId}`);
      }

      cleaningReport.rowsKept++;
      const mLabel = monthMap.get(dateObj.month) || `M${dateObj.month}`;
      cleaningReport.rowsPerMonth[mLabel] = (cleaningReport.rowsPerMonth[mLabel] || 0) + 1;
      const weekOfMonth = this.getWeekOfMonth(dateObj.day);

      // Verdict cells
      for (const p of parameters) {
        const rawAuto = row[p.autoCol];
        const rawManual = row[p.manualCol];

        const normA = this.normalizeVerdict(rawAuto);
        const normM = this.normalizeVerdict(rawManual);

        // Record unmapped
        if (!normA.clean && normA.raw) {
          cleaningReport.unmappedValues[normA.raw] = (cleaningReport.unmappedValues[normA.raw] || 0) + 1;
        }
        if (!normM.clean && normM.raw) {
          cleaningReport.unmappedValues[normM.raw] = (cleaningReport.unmappedValues[normM.raw] || 0) + 1;
        }

        // Cell pair where both are blank is not written
        if (!normA.clean && !normM.clean) continue;

        let outcome = "blank";
        if (normA.clean === "P" && normM.clean === "P") outcome = "true_pass";
        else if (normA.clean === "F" && normM.clean === "F") outcome = "true_fail";
        else if (normA.clean === "P" && normM.clean === "F") outcome = "false_pass";
        else if (normA.clean === "F" && normM.clean === "P") outcome = "false_fail";
        else if (normA.clean === "N" || normM.clean === "N") {
          outcome = (normA.clean === normM.clean) ? "na_agree" : "na_mismatch";
        }

        factVerdicts.push({
          segment: seg.name,
          date: dateObj.iso,
          month_label: mLabel,
          month_num: dateObj.month,
          week_of_month: weekOfMonth,
          call_id: rawCallId,
          auditor,
          param: p.name,
          auto: normA.clean,
          manual: normM.clean,
          outcome
        });

        cleaningReport.verdictCellsWritten++;
      }
    }

    // Step 2: Metric computation
    // Buckets for week and month
    const weekBuckets = new Map();  // key: param|month_label|week_of_month
    const monthBuckets = new Map(); // key: param|month_label
    const paramAuditorErrors = new Map(); // key: param -> auditor -> error count
    const paramAuditorAudits = new Map(); // key: param -> auditor -> total audits
    const paramWeekErrors = new Map();    // key: param -> weekKey -> error count

    for (const v of factVerdicts) {
      // Filter configured months only
      if (!configuredMonths.some(m => m.label === v.month_label)) continue;

      const weekKey = `${v.param}|${v.month_label}|${v.week_of_month}`;
      const monthKey = `${v.param}|${v.month_label}`;

      if (!weekBuckets.has(weekKey)) {
        weekBuckets.set(weekKey, { param: v.param, month_label: v.month_label, month_num: v.month_num, week_of_month: v.week_of_month, tp: 0, tf: 0, ff: 0, fp: 0 });
      }
      if (!monthBuckets.has(monthKey)) {
        monthBuckets.set(monthKey, { param: v.param, month_label: v.month_label, month_num: v.month_num, tp: 0, tf: 0, ff: 0, fp: 0 });
      }

      const wb = weekBuckets.get(weekKey);
      const mb = monthBuckets.get(monthKey);

      const isError = (v.outcome === "false_fail" || v.outcome === "false_pass");
      if (isError) {
        if (!paramAuditorErrors.has(v.param)) paramAuditorErrors.set(v.param, new Map());
        const aMap = paramAuditorErrors.get(v.param);
        aMap.set(v.auditor, (aMap.get(v.auditor) || 0) + 1);

        if (!paramWeekErrors.has(v.param)) paramWeekErrors.set(v.param, new Map());
        const wMap = paramWeekErrors.get(v.param);
        wMap.set(weekKey, (wMap.get(weekKey) || 0) + 1);
      }

      if (!paramAuditorAudits.has(v.param)) paramAuditorAudits.set(v.param, new Map());
      const audMap = paramAuditorAudits.get(v.param);
      audMap.set(v.auditor, (audMap.get(v.auditor) || 0) + 1);

      if (v.outcome === "true_pass") { wb.tp++; mb.tp++; }
      else if (v.outcome === "true_fail") { wb.tf++; mb.tf++; }
      else if (v.outcome === "false_fail") { wb.ff++; mb.ff++; }
      else if (v.outcome === "false_pass") { wb.fp++; mb.fp++; }
    }

    // Flag lines
    const recallFlagLine = config.recall_threshold - config.tolerance_pp;
    const specFlagLine = config.specificity_threshold - config.tolerance_pp;

    // Build agg_week table
    const aggWeek = [];
    for (const b of weekBuckets.values()) {
      const passSide = b.tp + b.ff;
      const failSide = b.tf + b.fp;

      const recall = passSide > 0 ? b.tp / passSide : null;
      const specificity = failSide > 0 ? b.tf / failSide : null;

      const recallJudged = passSide >= config.week_floor_pass_side ? 1 : 0;
      const specJudged = failSide >= config.week_floor_fail_side ? 1 : 0;

      const recallFlag = (recallJudged === 1 && recall !== null && recall < recallFlagLine) ? 1 : 0;
      const specFlag = (specJudged === 1 && specificity !== null && specificity < specFlagLine) ? 1 : 0;

      aggWeek.push({
        segment: seg.name,
        param: b.param,
        month_label: b.month_label,
        month_num: b.month_num,
        week_of_month: b.week_of_month,
        true_pass: b.tp,
        false_fail: b.ff,
        true_fail: b.tf,
        false_pass: b.fp,
        recall: recall !== null ? +recall.toFixed(4) : null,
        specificity: specificity !== null ? +specificity.toFixed(4) : null,
        recall_judged: recallJudged,
        specificity_judged: specJudged,
        recall_flag: recallFlag,
        specificity_flag: specFlag
      });
    }

    // Build agg_month table
    const aggMonth = [];
    for (const b of monthBuckets.values()) {
      const passSide = b.tp + b.ff;
      const failSide = b.tf + b.fp;

      const recall = passSide > 0 ? b.tp / passSide : null;
      const specificity = failSide > 0 ? b.tf / failSide : null;

      const recallJudged = passSide >= config.week_floor_pass_side ? 1 : 0;
      const specJudged = failSide >= config.week_floor_fail_side ? 1 : 0;

      const recallFlag = (recallJudged === 1 && recall !== null && recall < recallFlagLine) ? 1 : 0;
      const specFlag = (specJudged === 1 && specificity !== null && specificity < specFlagLine) ? 1 : 0;

      aggMonth.push({
        segment: seg.name,
        param: b.param,
        month_label: b.month_label,
        month_num: b.month_num,
        week_of_month: "Month",
        true_pass: b.tp,
        false_fail: b.ff,
        true_fail: b.tf,
        false_pass: b.fp,
        recall: recall !== null ? +recall.toFixed(4) : null,
        specificity: specificity !== null ? +specificity.toFixed(4) : null,
        recall_judged: recallJudged,
        specificity_judged: specJudged,
        recall_flag: recallFlag,
        specificity_flag: specFlag
      });
    }

    // Helper: compute status per metric according to Section 4.5
    function computeMetricStatus(judgedMonths, totalSideCalls, baseFloor) {
      if (totalSideCalls < baseFloor || judgedMonths.length === 0) {
        return "Low sample";
      }
      const allFlagged = judgedMonths.every(m => m.flag === 1);
      if (judgedMonths.length >= 2 && allFlagged) {
        return "Chronic";
      }
      if (judgedMonths.length === 1) {
        return judgedMonths[0].flag === 1 ? "Intermittent" : "Stable";
      }
      const firstFlagged = judgedMonths[0].flag === 1;
      const lastFlagged = judgedMonths[judgedMonths.length - 1].flag === 1;
      const laterClean = judgedMonths.slice(1).every(m => m.flag === 0);

      if (firstFlagged && laterClean) {
        return "Improving";
      }
      if (!firstFlagged && lastFlagged) {
        return "Regressing";
      }
      const anyFlagged = judgedMonths.some(m => m.flag === 1);
      if (anyFlagged) {
        return "Intermittent";
      }
      return "Stable";
    }

    // Helper: Recommended actions according to Section 4.6
    function getRecommendedAction(overallStatus, recallStatus, specStatus) {
      let base = "";
      switch (overallStatus) {
        case "Chronic":
          base = "Pull 40 disputed calls, re-classify error patterns, rewrite prompt instructions, and retest on ≥40 calls.";
          break;
        case "Regressing":
          base = "Investigate recent prompt or auditor drift; review last 2 weeks of disputed calls.";
          break;
        case "Intermittent":
          base = "Monitor variance across auditor shifts; check for edge-case ambiguity in prompt.";
          break;
        case "Improving":
          base = "Prompt improvements verified; continue monitoring for 2 more weeks to confirm stability.";
          break;
        case "Stable":
          base = "System performing within acceptable thresholds; maintain current prompt.";
          break;
        case "Over-corrected":
          base = "Prompt over-relaxed to boost recall at expense of specificity; tighten fail boundaries.";
          break;
        case "Low sample":
        default:
          base = "Insufficient sample size to evaluate; add more audited calls.";
          break;
      }

      if (recallStatus === "Low sample" && specStatus !== "Low sample") {
        base += " (Note: Recall Low sample)";
      } else if (specStatus === "Low sample" && recallStatus !== "Low sample") {
        base += " (Note: Specificity Low sample)";
      }
      return base;
    }

    // Status priority
    const statusPriority = {
      "Chronic": 1,
      "Regressing": 2,
      "Intermittent": 3,
      "Improving": 4,
      "Stable": 5,
      "Low sample": 6
    };

    // Build param_status table (Step 2 & Section 5.1)
    const paramStatus = [];
    const failures = [];
    const repetitiveAllWeeks = [];

    for (const p of parameters) {
      // Month rows sorted chronologically
      const mRows = aggMonth
        .filter(m => m.param === p.name)
        .sort((a, b) => a.month_num - b.month_num);

      // Week rows
      const wRows = aggWeek.filter(w => w.param === p.name);

      let totalTP = 0, totalTF = 0, totalFF = 0, totalFP = 0;
      mRows.forEach(m => {
        totalTP += m.true_pass;
        totalTF += m.true_fail;
        totalFF += m.false_fail;
        totalFP += m.false_pass;
      });

      const passSideCalls = totalTP + totalFF;
      const failSideCalls = totalTF + totalFP;

      // Judged months for recall & specificity
      const recallJudgedMonths = mRows
        .filter(m => m.recall_judged === 1)
        .map(m => ({ month: m.month_label, rate: m.recall, flag: m.recall_flag, passSide: m.true_pass + m.false_fail }));

      const specJudgedMonths = mRows
        .filter(m => m.specificity_judged === 1)
        .map(m => ({ month: m.month_label, rate: m.specificity, flag: m.specificity_flag, failSide: m.true_fail + m.false_pass }));

      const recallStatus = computeMetricStatus(recallJudgedMonths, passSideCalls, config.base_floor_pass_side);
      const specStatus = computeMetricStatus(specJudgedMonths, failSideCalls, config.base_floor_fail_side);

      // Over-corrected check (Section 4.6):
      // Specificity is not Low sample and from first month to latest month with >= 5 fail side calls,
      // recall rose 5pp or more and specificity fell 20pp or more.
      let isOverCorrected = false;
      if (specStatus !== "Low sample" && specJudgedMonths.length >= 2) {
        const firstM = specJudgedMonths[0];
        const lastM = specJudgedMonths[specJudgedMonths.length - 1];
        const firstMonthAll = mRows.find(m => m.month_label === firstM.month);
        const lastMonthAll = mRows.find(m => m.month_label === lastM.month);

        if (firstMonthAll && lastMonthAll && firstMonthAll.recall !== null && lastMonthAll.recall !== null && firstM.rate !== null && lastM.rate !== null) {
          const recallGain = lastMonthAll.recall - firstMonthAll.recall;
          const specDrop = firstM.rate - lastM.rate;
          if (recallGain >= config.over_corrected_recall_gain_pp && specDrop >= config.over_corrected_specificity_drop_pp) {
            isOverCorrected = true;
          }
        }
      }

      let overallStatus = "Low sample";
      if (isOverCorrected) {
        overallStatus = "Over-corrected";
      } else if (recallStatus === "Low sample" && specStatus === "Low sample") {
        overallStatus = "Low sample";
      } else {
        const pR = statusPriority[recallStatus] || 99;
        const pS = statusPriority[specStatus] || 99;
        overallStatus = pR <= pS ? recallStatus : specStatus;
      }

      // Weeks below & weeks judged
      let weeksJudgedCount = 0;
      let weeksBelowCount = 0;
      wRows.forEach(w => {
        if (w.recall_judged === 1) {
          weeksJudgedCount++;
          if (w.recall_flag === 1) weeksBelowCount++;
        }
        if (w.specificity_judged === 1) {
          weeksJudgedCount++;
          if (w.specificity_flag === 1) weeksBelowCount++;
        }
      });

      // Dynamic month columns
      const monthCols = {};
      configuredMonths.forEach(m => {
        const mRow = mRows.find(r => r.month_label === m.label);
        monthCols[`${m.label}_recall`] = mRow && mRow.recall !== null ? mRow.recall : null;
        monthCols[`${m.label}_specificity`] = mRow && mRow.specificity !== null ? mRow.specificity : null;
        monthCols[`${m.label}_recall_flag`] = mRow ? mRow.recall_flag : 0;
        monthCols[`${m.label}_specificity_flag`] = mRow ? mRow.specificity_flag : 0;
        monthCols[`${m.label}_recall_judged`] = mRow ? mRow.recall_judged : 0;
        monthCols[`${m.label}_specificity_judged`] = mRow ? mRow.specificity_judged : 0;
      });

      const action = getRecommendedAction(overallStatus, recallStatus, specStatus);

      paramStatus.push({
        segment: seg.name,
        param: p.name,
        ...monthCols,
        weeks_below: weeksBelowCount,
        weeks_judged: weeksJudgedCount,
        false_fails: totalFF,
        false_passes: totalFP,
        pass_side_calls: passSideCalls,
        fail_side_calls: failSideCalls,
        recall_status: recallStatus,
        specificity_status: specStatus,
        overall_status: overallStatus,
        action
      });

      // Section 4.7: Repetitive Failures table
      const metricsToCheck = [
        { metric: "Recall", status: recallStatus, judgedMonths: recallJudgedMonths, wFlagged: wRows.filter(w => w.recall_flag === 1).length, wJudged: wRows.filter(w => w.recall_judged === 1).length, errors: totalFF, sideCalls: passSideCalls, baseFloor: config.base_floor_pass_side },
        { metric: "Specificity", status: specStatus, judgedMonths: specJudgedMonths, wFlagged: wRows.filter(w => w.specificity_flag === 1).length, wJudged: wRows.filter(w => w.specificity_judged === 1).length, errors: totalFP, sideCalls: failSideCalls, baseFloor: config.base_floor_fail_side }
      ];

      for (const mc of metricsToCheck) {
        const mFlaggedCount = mc.judgedMonths.filter(m => m.flag === 1).length;
        const isRepetitive = mc.wFlagged >= config.repetitive_min_red_weeks || mFlaggedCount >= config.repetitive_min_red_months;

        if (isRepetitive) {
          let fStatus = "Ongoing";
          if (mc.sideCalls < mc.baseFloor) {
            fStatus = "Low sample";
          } else if (mc.judgedMonths.length > 0) {
            const lastMonth = mc.judgedMonths[mc.judgedMonths.length - 1];
            if (lastMonth.flag === 1) {
              if (mc.judgedMonths.length >= 2) {
                const prevMonth = mc.judgedMonths[mc.judgedMonths.length - 2];
                if ((prevMonth.rate - lastMonth.rate) >= config.worsening_drop_pp) {
                  fStatus = "Ongoing, worsening";
                }
              }
            } else {
              fStatus = "Resolved in latest month";
            }
          }

          let reason = "";
          if (isOverCorrected) {
            reason = "Prompt over-corrected: recall gained while specificity dropped significantly.";
          } else if (mc.metric === "Recall") {
            reason = "Auto QA fails calls the auditor passes; the prompt is stricter or more literal than the auditor.";
          } else {
            reason = "Auto QA passes calls the auditor fails; the prompt is more lenient or lacks a fail condition.";
          }

          // Auditor Concentration check
          const aMap = paramAuditorErrors.get(p.name) || new Map();
          const audAuditMap = paramAuditorAudits.get(p.name) || new Map();
          let auditorNote = "";
          let totalAuditsForParam = 0;
          audAuditMap.forEach(cnt => totalAuditsForParam += cnt);

          for (const [aud, errCount] of aMap.entries()) {
            if (errCount >= config.auditor_flag_min_errors) {
              const errShare = errCount / (mc.errors || 1);
              const auditShare = (audAuditMap.get(aud) || 0) / (totalAuditsForParam || 1);
              if (errShare >= config.auditor_flag_share && auditShare > 0 && (errShare / auditShare) >= config.auditor_flag_ratio) {
                auditorNote = `Auditor concentration: ${aud} holds ${(errShare * 100).toFixed(0)}% of disputes. Clear 20 disputed calls with auditor first.`;
                break;
              }
            }
          }

          // Burst check (top 2 weeks >= 60% of errors)
          const wMap = paramWeekErrors.get(p.name) || new Map();
          const wCounts = Array.from(wMap.values()).sort((a, b) => b - a);
          let burstNote = "";
          if (mc.wJudged >= 4 && wCounts.length >= 2) {
            const top2 = (wCounts[0] || 0) + (wCounts[1] || 0);
            if ((top2 / (mc.errors || 1)) >= config.burst_top2_share) {
              burstNote = `Burst flag: top two weeks account for ${((top2 / (mc.errors || 1)) * 100).toFixed(0)}% of total errors.`;
            }
          }

          const trendStr = mc.judgedMonths.map(m => `${m.month} ${m.rate !== null ? (m.rate * 100).toFixed(1) + '%' : '-'}`).join(" -> ");
          const observation = [trendStr, `${mc.wFlagged} of ${mc.wJudged} weeks flagged`, `${mc.errors} errors`, auditorNote, burstNote].filter(Boolean).join(" | ");

          let nextStep = "";
          if (fStatus === "Low sample") {
            nextStep = "Low sample: add to audit sample.";
          } else if (fStatus === "Resolved in latest month") {
            nextStep = "Resolved: no prompt change, watch two more weeks.";
          } else if (auditorNote) {
            nextStep = "Clear 20 disputed calls with the auditor first.";
          } else {
            nextStep = "Pull 40 disputed calls, classify error modes, rewrite prompt, retest on ≥40 calls.";
          }

          failures.push({
            segment: seg.name,
            param: p.name,
            metric: mc.metric,
            status: fStatus,
            weeks_below: mc.wFlagged,
            weeks_judged: mc.wJudged,
            errors: mc.errors,
            reason,
            observation,
            next_step: nextStep
          });
        }
      }

      // Section 4.8: Every Week Below Threshold table (repetitive_all_weeks)
      configuredMonths.forEach(m => {
        const mWeeks = wRows.filter(w => w.month_label === m.label);
        const mRow = mRows.find(r => r.month_label === m.label);

        // Check Recall
        const rJudgedWeeks = mWeeks.filter(w => w.recall_judged === 1);
        if (rJudgedWeeks.length >= config.all_weeks_min_judged && rJudgedWeeks.every(w => w.recall_flag === 1)) {
          repetitiveAllWeeks.push({
            segment: seg.name,
            param: p.name,
            month_label: m.label,
            metric: "Recall",
            weeks_below: rJudgedWeeks.length,
            weeks_judged: rJudgedWeeks.length,
            month_rate: mRow && mRow.recall !== null ? +(mRow.recall * 100).toFixed(1) : null,
            errors: mRow ? mRow.false_fail : 0
          });
        }

        // Check Specificity
        const sJudgedWeeks = mWeeks.filter(w => w.specificity_judged === 1);
        if (sJudgedWeeks.length >= config.all_weeks_min_judged && sJudgedWeeks.every(w => w.specificity_flag === 1)) {
          repetitiveAllWeeks.push({
            segment: seg.name,
            param: p.name,
            month_label: m.label,
            metric: "Specificity",
            weeks_below: sJudgedWeeks.length,
            weeks_judged: sJudgedWeeks.length,
            month_rate: mRow && mRow.specificity !== null ? +(mRow.specificity * 100).toFixed(1) : null,
            errors: mRow ? mRow.false_pass : 0
          });
        }
      });
    }

    // Sort param_status by overall status priority then false_fails + false_passes descending
    paramStatus.sort((a, b) => {
      const pA = a.overall_status === "Over-corrected" ? 0 : (statusPriority[a.overall_status] || 99);
      const pB = b.overall_status === "Over-corrected" ? 0 : (statusPriority[b.overall_status] || 99);
      if (pA !== pB) return pA - pB;
      return (b.false_fails + b.false_passes) - (a.false_fails + a.false_passes);
    });

    // Sort failures by status (worsening, ongoing, resolved, low sample) then errors descending
    const failStatusOrder = { "Ongoing, worsening": 1, "Ongoing": 2, "Resolved in latest month": 3, "Low sample": 4 };
    failures.sort((a, b) => {
      const oA = failStatusOrder[a.status] || 99;
      const oB = failStatusOrder[b.status] || 99;
      if (oA !== oB) return oA - oB;
      return b.errors - a.errors;
    });

    // Overall status counts summary
    const statusCounts = {
      Chronic: 0,
      Regressing: 0,
      Intermittent: 0,
      Improving: 0,
      Stable: 0,
      "Over-corrected": 0,
      "Low sample": 0
    };
    paramStatus.forEach(p => {
      if (statusCounts[p.overall_status] !== undefined) {
        statusCounts[p.overall_status]++;
      }
    });

    const runMeta = {
      timestamp: new Date().toISOString(),
      segment: seg.name,
      segmentId: seg.id,
      distinctCalls: distinctCalls.size,
      parametersCount: parameters.length,
      statusCounts,
      thresholds: {
        recall_target: `${(config.recall_threshold * 100).toFixed(0)}%`,
        recall_flag_line: `<${(recallFlagLine * 100).toFixed(0)}%`,
        specificity_target: `${(config.specificity_threshold * 100).toFixed(0)}%`,
        specificity_flag_line: `<${(specFlagLine * 100).toFixed(0)}%`,
        tolerance_pp: `${(config.tolerance_pp * 100).toFixed(0)}%`,
        week_floor_pass_side: config.week_floor_pass_side,
        week_floor_fail_side: config.week_floor_fail_side,
        base_floor_pass_side: config.base_floor_pass_side,
        base_floor_fail_side: config.base_floor_fail_side
      }
    };

    return {
      run_meta: runMeta,
      statusCounts,
      param_status: paramStatus,
      agg_week: aggWeek,
      agg_month: aggMonth,
      failures,
      repetitive_all_weeks: repetitiveAllWeeks,
      cleaning_report: cleaningReport,
      fact_verdicts_sample: factVerdicts.slice(0, 100),
      total_fact_verdicts: factVerdicts.length,
      configured_months: configuredMonths
    };
  }
}

module.exports = PipelineService;
