// Accuracy pipeline: builds the 6 output tables (run_meta, agg_week, agg_month,
// param_status, failures, repetitive_all_weeks) from the already-parsed segment in
// memory, so it uses exactly the same rows and verdicts as the dashboard.
const { weekOfMonth, outcome, gte, lt, round4 } = require("./rules");
const store = require("./store");

const DEFAULT_CONFIG = {
  recall_threshold: 0.90,
  specificity_threshold: 0.80,
  tolerance_pp: 0.02,                  // flag lines: recall < 88%, specificity < 78%
  week_floor_pass_side: 10,
  week_floor_fail_side: 5,
  base_floor_pass_side: 30,
  base_floor_fail_side: 15,
  repetitive_min_red_weeks: 2,
  repetitive_min_red_months: 2,
  all_weeks_min_judged: 3,
  worsening_drop_pp: 0.03,
  over_corrected_recall_gain_pp: 0.05,
  over_corrected_specificity_drop_pp: 0.20,
  auditor_flag_min_errors: 15,
  auditor_flag_share: 0.40,
  auditor_flag_ratio: 2.0,
  burst_top2_share: 0.60,
  months_window: 3                     // rolling window of the latest N months with data
};

const NUMERIC_LIMITS = {
  recall_threshold: [0, 1], specificity_threshold: [0, 1], tolerance_pp: [0, 0.5],
  week_floor_pass_side: [1, 1000], week_floor_fail_side: [1, 1000], base_floor_pass_side: [1, 10000], base_floor_fail_side: [1, 10000],
  repetitive_min_red_weeks: [1, 52], repetitive_min_red_months: [1, 12], all_weeks_min_judged: [1, 5],
  worsening_drop_pp: [0, 1], over_corrected_recall_gain_pp: [0, 1], over_corrected_specificity_drop_pp: [0, 1],
  auditor_flag_min_errors: [1, 10000], auditor_flag_share: [0, 1], auditor_flag_ratio: [0, 100], burst_top2_share: [0, 1],
  months_window: [1, 12]
};

const MON = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];
const STATUS_PRIORITY = { "Over-corrected": 0, Chronic: 1, Regressing: 2, Intermittent: 3, Improving: 4, Stable: 5, "Low sample": 6 };
const FAILURE_ORDER = { "Ongoing, worsening": 1, Ongoing: 2, "Resolved in latest month": 3, "Low sample": 4 };

const ACTIONS = {
  Chronic: "Pull 40 disputed calls, re-classify error patterns, rewrite prompt instructions, and retest on at least 40 calls.",
  Regressing: "Investigate recent prompt or auditor drift; review the last 2 weeks of disputed calls.",
  Intermittent: "Monitor variance across auditor shifts; check for edge-case ambiguity in the prompt.",
  Improving: "Prompt improvements verified; keep monitoring for 2 more weeks to confirm stability.",
  Stable: "Within thresholds; keep the current prompt.",
  "Over-corrected": "Prompt was relaxed to lift recall at the cost of specificity; tighten the fail conditions.",
  "Low sample": "Not enough audited calls to judge; add more audited calls."
};

function metricStatus(judged, sideCalls, baseFloor) {
  if (sideCalls < baseFloor || judged.length === 0) return "Low sample";
  if (judged.length >= 2 && judged.every(m => m.flag)) return "Chronic";
  if (judged.length === 1) return judged[0].flag ? "Intermittent" : "Stable";
  const first = judged[0].flag;
  const last = judged[judged.length - 1].flag;
  if (first && judged.slice(1).every(m => !m.flag)) return "Improving";
  if (!first && last) return "Regressing";
  if (judged.some(m => m.flag)) return "Intermittent";
  return "Stable";
}

function rate(n, d) {
  return d > 0 ? round4(n / d) : null;
}

class PipelineService {
  constructor(dataService) {
    this.dataService = dataService;
    this.config = { ...DEFAULT_CONFIG, ...store.readJson("pipeline_config.json", {}) };
    this.cache = new Map();
  }

  reloadConfig() {
    this.config = { ...DEFAULT_CONFIG, ...store.readJson("pipeline_config.json", {}) };
    this.cache.clear();
  }

  saveConfig(input) {
    const next = { ...this.config };
    for (const [k, v] of Object.entries(input || {})) {
      if (!(k in DEFAULT_CONFIG)) continue; // ignore unknown keys
      const n = Number(v);
      const [lo, hi] = NUMERIC_LIMITS[k];
      if (!Number.isFinite(n) || n < lo || n > hi) throw new Error(`${k} must be a number between ${lo} and ${hi}`);
      next[k] = n;
    }
    this.config = next;
    store.writeJson("pipeline_config.json", this.config);
    this.cache.clear();
    return { success: true, config: this.config };
  }

  resetConfig() {
    this.config = { ...DEFAULT_CONFIG };
    store.remove("pipeline_config.json");
    this.cache.clear();
    return { success: true, config: this.config };
  }

  runPipeline(segmentId = "pc-male", options = {}) {
    const cfg = { ...this.config, ...(options.config || {}) };
    const key = `${segmentId}|${this.dataService.dataVersion}|${JSON.stringify(cfg)}`;
    if (this.cache.has(key)) return this.cache.get(key);
    const result = this.compute(this.dataService.getSegment(segmentId), cfg);
    if (this.cache.size > 50) this.cache.clear();
    this.cache.set(key, result);
    return result;
  }

  compute(seg, cfg) {
    const recallLine = cfg.recall_threshold - cfg.tolerance_pp;
    const specLine = cfg.specificity_threshold - cfg.tolerance_pp;

    // ---- Months in the window (year aware, chronological) ------------------
    const allMonths = [...new Set(seg.calls.filter(c => c.date).map(c => c.date.slice(0, 7)))].sort();
    const windowKeys = allMonths.slice(-Math.max(1, Math.round(cfg.months_window)));
    const months = windowKeys.map(k => {
      const [y, m] = k.split("-").map(Number);
      return { key: k, num: m, year: y, label: `${MON[m - 1]} '${String(y).slice(-2)}` };
    });
    const monthByKey = new Map(months.map(m => [m.key, m]));

    // ---- Fact table ---------------------------------------------------------
    const facts = [];
    const rowsPerMonth = {};
    let verdictCells = 0;
    for (const c of seg.calls) {
      if (!c.date) continue;
      const mk = c.date.slice(0, 7);
      const label = monthByKey.has(mk) ? monthByKey.get(mk).label : mk;
      rowsPerMonth[label] = (rowsPerMonth[label] || 0) + 1;
      if (!monthByKey.has(mk)) continue;
      const day = Number(c.date.slice(8, 10));
      const week = weekOfMonth(day);
      for (const [param, v] of Object.entries(c.params)) {
        verdictCells++;
        facts.push({ date: c.date, month: mk, week, call_id: c.id, auditor: c.auditor, param, auto: v.auto, manual: v.manual, outcome: outcome(v.auto, v.manual) });
      }
    }

    // ---- Buckets ------------------------------------------------------------
    const weekB = new Map();
    const monthB = new Map();
    // per param and metric: errors and side-call audits by auditor; errors by week
    const blank = () => ({ recall: new Map(), specificity: new Map() });
    const audErr = new Map(), audSide = new Map(), weekErr = new Map();
    const bump = (map, param, metric, k) => {
      if (!map.has(param)) map.set(param, blank());
      const m = map.get(param)[metric];
      m.set(k, (m.get(k) || 0) + 1);
    };

    for (const f of facts) {
      const wk = `${f.param}|${f.month}|${f.week}`;
      const mk = `${f.param}|${f.month}`;
      if (!weekB.has(wk)) weekB.set(wk, { param: f.param, month: f.month, week: f.week, tp: 0, tf: 0, ff: 0, fp: 0 });
      if (!monthB.has(mk)) monthB.set(mk, { param: f.param, month: f.month, tp: 0, tf: 0, ff: 0, fp: 0 });
      const w = weekB.get(wk), m = monthB.get(mk);
      switch (f.outcome) {
        case "true_pass": w.tp++; m.tp++; bump(audSide, f.param, "recall", f.auditor); break;
        case "false_fail": w.ff++; m.ff++; bump(audSide, f.param, "recall", f.auditor); bump(audErr, f.param, "recall", f.auditor); bump(weekErr, f.param, "recall", wk); break;
        case "true_fail": w.tf++; m.tf++; bump(audSide, f.param, "specificity", f.auditor); break;
        case "false_pass": w.fp++; m.fp++; bump(audSide, f.param, "specificity", f.auditor); bump(audErr, f.param, "specificity", f.auditor); bump(weekErr, f.param, "specificity", wk); break;
        default: break;
      }
    }

    const toRow = (b, isMonth) => {
      const mo = monthByKey.get(b.month);
      const pass = b.tp + b.ff, fail = b.tf + b.fp;
      const recall = rate(b.tp, pass), spec = rate(b.tf, fail);
      // Month rows are judged on the same floors as weeks (10 pass side, 5 fail side)
      const rj = pass >= cfg.week_floor_pass_side ? 1 : 0;
      const sj = fail >= cfg.week_floor_fail_side ? 1 : 0;
      return {
        segment: seg.name, param: b.param, month_key: b.month, month_label: mo.label, month_num: mo.num, year: mo.year,
        week_of_month: isMonth ? "Month" : b.week,
        true_pass: b.tp, false_fail: b.ff, true_fail: b.tf, false_pass: b.fp,
        recall, specificity: spec,
        recall_judged: rj, specificity_judged: sj,
        recall_flag: rj && recall !== null && lt(recall, recallLine) ? 1 : 0,
        specificity_flag: sj && spec !== null && lt(spec, specLine) ? 1 : 0
      };
    };
    const sortRows = (a, b) => a.param.localeCompare(b.param) || a.month_key.localeCompare(b.month_key) || String(a.week_of_month).localeCompare(String(b.week_of_month));
    const aggWeek = [...weekB.values()].map(b => toRow(b, false)).sort(sortRows);
    const aggMonth = [...monthB.values()].map(b => toRow(b, true)).sort(sortRows);

    // ---- Per parameter ------------------------------------------------------
    const paramStatus = [], failures = [], allWeeks = [];
    for (const p of seg.parameters) {
      const mRows = aggMonth.filter(r => r.param === p.name);
      const wRows = aggWeek.filter(r => r.param === p.name);
      const sum = k => mRows.reduce((s, r) => s + r[k], 0);
      const TP = sum("true_pass"), TF = sum("true_fail"), FF = sum("false_fail"), FP = sum("false_pass");
      const passSide = TP + FF, failSide = TF + FP;

      const rJ = mRows.filter(r => r.recall_judged).map(r => ({ month: r.month_label, rate: r.recall, flag: r.recall_flag }));
      const sJ = mRows.filter(r => r.specificity_judged).map(r => ({ month: r.month_label, rate: r.specificity, flag: r.specificity_flag }));
      const recallStatus = metricStatus(rJ, passSide, cfg.base_floor_pass_side);
      const specStatus = metricStatus(sJ, failSide, cfg.base_floor_fail_side);

      // Over-corrected: from first to latest judged month, recall up >= 5pp and specificity down >= 20pp
      let overCorrected = false;
      if (specStatus !== "Low sample" && recallStatus !== "Low sample" && rJ.length >= 2 && sJ.length >= 2) {
        const gain = rJ[rJ.length - 1].rate - rJ[0].rate;
        const drop = sJ[0].rate - sJ[sJ.length - 1].rate;
        overCorrected = gte(gain, cfg.over_corrected_recall_gain_pp) && gte(drop, cfg.over_corrected_specificity_drop_pp);
      }

      let overall;
      if (overCorrected) overall = "Over-corrected";
      else if (recallStatus === "Low sample" && specStatus === "Low sample") overall = "Low sample";
      else overall = STATUS_PRIORITY[recallStatus] <= STATUS_PRIORITY[specStatus] ? recallStatus : specStatus;

      let action = ACTIONS[overall];
      if (recallStatus === "Low sample" && specStatus !== "Low sample") action += " (Recall: low sample.)";
      if (specStatus === "Low sample" && recallStatus !== "Low sample") action += " (Specificity: low sample.)";

      const rWJ = wRows.filter(w => w.recall_judged), sWJ = wRows.filter(w => w.specificity_judged);
      const rWF = rWJ.filter(w => w.recall_flag), sWF = sWJ.filter(w => w.specificity_flag);
      const weekKey = w => `${w.month_key}|${w.week_of_month}`;
      const judgedWeeks = new Set([...rWJ, ...sWJ].map(weekKey));
      const flaggedWeeks = new Set([...rWF, ...sWF].map(weekKey));

      const monthCols = {};
      for (const mo of months) {
        const r = mRows.find(x => x.month_key === mo.key);
        monthCols[`${mo.key}_recall`] = r ? r.recall : null;
        monthCols[`${mo.key}_specificity`] = r ? r.specificity : null;
        monthCols[`${mo.key}_recall_flag`] = r ? r.recall_flag : 0;
        monthCols[`${mo.key}_specificity_flag`] = r ? r.specificity_flag : 0;
        monthCols[`${mo.key}_recall_judged`] = r ? r.recall_judged : 0;
        monthCols[`${mo.key}_specificity_judged`] = r ? r.specificity_judged : 0;
      }

      paramStatus.push({
        segment: seg.name, param: p.name, ...monthCols,
        weeks_below: flaggedWeeks.size, weeks_judged: judgedWeeks.size,
        recall_weeks_below: rWF.length, recall_weeks_judged: rWJ.length,
        specificity_weeks_below: sWF.length, specificity_weeks_judged: sWJ.length,
        false_fails: FF, false_passes: FP, pass_side_calls: passSide, fail_side_calls: failSide,
        recall_status: recallStatus, specificity_status: specStatus, overall_status: overall, action
      });

      // ---- Repetitive failures (per metric) ----
      const metrics = [
        { metric: "Recall", key: "recall", judged: rJ, wFlag: rWF.length, wJudged: rWJ.length, errors: FF, side: passSide, floor: cfg.base_floor_pass_side },
        { metric: "Specificity", key: "specificity", judged: sJ, wFlag: sWF.length, wJudged: sWJ.length, errors: FP, side: failSide, floor: cfg.base_floor_fail_side }
      ];
      for (const mc of metrics) {
        const mFlag = mc.judged.filter(m => m.flag).length;
        if (!(mc.wFlag >= cfg.repetitive_min_red_weeks || mFlag >= cfg.repetitive_min_red_months)) continue;

        let status = "Ongoing";
        if (mc.side < mc.floor) status = "Low sample";
        else if (mc.judged.length) {
          const last = mc.judged[mc.judged.length - 1];
          if (!last.flag) status = "Resolved in latest month";
          else if (mc.judged.length >= 2 && gte(mc.judged[mc.judged.length - 2].rate - last.rate, cfg.worsening_drop_pp)) status = "Ongoing, worsening";
        }

        const reason = overCorrected
          ? "Prompt over-corrected: recall gained while specificity dropped sharply."
          : mc.metric === "Recall"
            ? "Auto QA fails calls the auditor passes; the prompt is stricter or more literal than the auditor."
            : "Auto QA passes calls the auditor fails; the prompt is more lenient or lacks a fail condition.";

        // Auditor concentration: this metric's errors and this metric's side calls only
        const errs = (audErr.get(p.name) || blank())[mc.key];
        const sides = (audSide.get(p.name) || blank())[mc.key];
        let auditorNote = "";
        for (const [aud, n] of [...errs.entries()].sort((a, b) => b[1] - a[1])) {
          if (n < cfg.auditor_flag_min_errors || mc.errors === 0 || mc.side === 0) continue;
          const errShare = n / mc.errors;
          const auditShare = (sides.get(aud) || 0) / mc.side;
          if (gte(errShare, cfg.auditor_flag_share) && auditShare > 0 && gte(errShare / auditShare, cfg.auditor_flag_ratio)) {
            auditorNote = `Auditor concentration: ${aud} holds ${(errShare * 100).toFixed(0)}% of ${mc.metric.toLowerCase()} disputes on ${(auditShare * 100).toFixed(0)}% of audits.`;
            break;
          }
        }

        // Burst: top 2 weeks hold >= 60% of this metric's errors
        let burstNote = "";
        const wCounts = [...((weekErr.get(p.name) || blank())[mc.key]).values()].sort((a, b) => b - a);
        if (mc.wJudged >= 4 && wCounts.length >= 2 && mc.errors > 0) {
          const share = (wCounts[0] + wCounts[1]) / mc.errors;
          if (gte(share, cfg.burst_top2_share)) burstNote = `Burst: top two weeks hold ${(share * 100).toFixed(0)}% of errors.`;
        }

        const trend = mc.judged.map(m => `${m.month} ${m.rate !== null ? (m.rate * 100).toFixed(1) + "%" : "-"}`).join(" -> ");
        const nextStep = status === "Low sample" ? "Low sample: add to the audit sample."
          : status === "Resolved in latest month" ? "Resolved: no prompt change, watch two more weeks."
          : auditorNote ? "Clear 20 disputed calls with the auditor first."
          : "Pull 40 disputed calls, classify error modes, rewrite the prompt, retest on at least 40 calls.";

        failures.push({
          segment: seg.name, param: p.name, metric: mc.metric, status,
          weeks_below: mc.wFlag, weeks_judged: mc.wJudged, errors: mc.errors, reason,
          observation: [trend, `${mc.wFlag} of ${mc.wJudged} weeks flagged`, `${mc.errors} errors`, auditorNote, burstNote].filter(Boolean).join(" | "),
          next_step: nextStep
        });
      }

      // ---- Every judged week below threshold in a month ----
      for (const mo of months) {
        const wk = wRows.filter(w => w.month_key === mo.key);
        const mr = mRows.find(r => r.month_key === mo.key);
        for (const [metric, jk, fk, rk, ek] of [["Recall", "recall_judged", "recall_flag", "recall", "false_fail"], ["Specificity", "specificity_judged", "specificity_flag", "specificity", "false_pass"]]) {
          const judged = wk.filter(w => w[jk]);
          if (judged.length >= cfg.all_weeks_min_judged && judged.every(w => w[fk])) {
            allWeeks.push({ segment: seg.name, param: p.name, month_key: mo.key, month_label: mo.label, metric, weeks_below: judged.length, weeks_judged: judged.length, month_rate: mr && mr[rk] !== null ? +(mr[rk] * 100).toFixed(1) : null, errors: mr ? mr[ek] : 0 });
          }
        }
      }
    }

    paramStatus.sort((a, b) => (STATUS_PRIORITY[a.overall_status] - STATUS_PRIORITY[b.overall_status]) || ((b.false_fails + b.false_passes) - (a.false_fails + a.false_passes)));
    failures.sort((a, b) => ((FAILURE_ORDER[a.status] || 99) - (FAILURE_ORDER[b.status] || 99)) || (b.errors - a.errors));

    const statusCounts = Object.fromEntries(Object.keys(STATUS_PRIORITY).map(k => [k, 0]));
    paramStatus.forEach(p => { statusCounts[p.overall_status]++; });

    const issues = seg.issues || {};
    const windowCalls = seg.calls.filter(c => c.date && monthByKey.has(c.date.slice(0, 7)));
    return {
      run_meta: {
        timestamp: new Date().toISOString(),
        segment: seg.name,
        segmentId: seg.id,
        sheetName: seg.sheetName,
        months: months.map(m => m.label),
        audit_rows: windowCalls.length,
        distinctCalls: new Set(windowCalls.map(c => c.id)).size,
        parametersCount: seg.parameters.length,
        statusCounts,
        thresholds: {
          recall_target: `${(cfg.recall_threshold * 100).toFixed(0)}%`,
          recall_flag_line: `<${(recallLine * 100).toFixed(0)}%`,
          specificity_target: `${(cfg.specificity_threshold * 100).toFixed(0)}%`,
          specificity_flag_line: `<${(specLine * 100).toFixed(0)}%`,
          tolerance_pp: `${(cfg.tolerance_pp * 100).toFixed(0)}pp`,
          week_floor_pass_side: cfg.week_floor_pass_side,
          week_floor_fail_side: cfg.week_floor_fail_side,
          base_floor_pass_side: cfg.base_floor_pass_side,
          base_floor_fail_side: cfg.base_floor_fail_side
        }
      },
      statusCounts,
      param_status: paramStatus,
      agg_week: aggWeek,
      agg_month: aggMonth,
      failures,
      repetitive_all_weeks: allWeeks,
      cleaning_report: {
        parametersCount: seg.parameters.length,
        parametersWithoutManual: seg.parametersWithoutManual || [],
        rowsKept: seg.calls.length,
        rowsSkippedNoVerdict: issues.skippedNoVerdict || 0,
        rowsDroppedNoDate: issues.unparsedDateCount || 0,
        droppedSamples: (issues.unparsedDates || []).slice(0, 10),
        unmappedValues: issues.unmappedValues || {},
        duplicateCallIds: issues.duplicateRows || 0,
        rowsPerMonth,
        verdictCellsWritten: verdictCells
      },
      fact_verdicts_sample: facts.slice(0, 100),
      total_fact_verdicts: facts.length,
      configured_months: months
    };
  }
}

module.exports = PipelineService;
module.exports.DEFAULT_CONFIG = DEFAULT_CONFIG;
module.exports.metricStatus = metricStatus;
