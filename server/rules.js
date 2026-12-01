// Single source of truth for the Traya Auto QA build specification rules.
// Used by both the dashboard (dataService) and the accuracy pipeline (pipelineService),
// so the two pages can never disagree on how a cell, a date or a row is read.

// ---------------------------------------------------------------------------
// Section 3.1: verdict normalisation
// Returns "P", "F", "N" or "" (blank). Anything not matching P/F/N is blank,
// including "-", "Incomplete call", "Language issue", "Call drop".
// ---------------------------------------------------------------------------
const VERDICT = { PASS: "P", FAIL: "F", NA: "N", BLANK: "" };

function normalizeVerdict(raw) {
  if (raw === undefined || raw === null) return VERDICT.BLANK;
  let s = String(raw).toLowerCase();
  const paren = s.indexOf("(");
  if (paren !== -1) s = s.slice(0, paren);
  s = s.replace(/[^a-z0-9\/\s\-]/g, "").trim(); // stray quotes, dots, commas: "Fail'" -> "fail"
  if (!s) return VERDICT.BLANK;

  // Pass: p followed by two or more of a, s, e; lone p; "pace" (auditor typo); "p-ass"
  if (s === "p" || s === "pace" || s === "p-ass" || /^p[ase]{2,}$/.test(s)) return VERDICT.PASS;
  // Fail: lone f, or f followed by 1 to 5 of a, i, s, l
  if (s === "f" || /^f[aisl]{1,5}$/.test(s)) return VERDICT.FAIL;
  // NA: na, naa, n/a, n a, ma, n
  if (/^(na|naa|n\/a|n\s+a|ma|n)$/.test(s)) return VERDICT.NA;
  return VERDICT.BLANK;
}

// ---------------------------------------------------------------------------
// Date normalisation
// Returns { iso, year, month, day } or null. Never returns a raw string and
// never guesses: an unknown month name or an impossible date returns null so
// the row is reported as an unparsed date instead of being silently misplaced.
// ---------------------------------------------------------------------------
const MONTHS = {
  jan: 1, feb: 2, mar: 3, apr: 4, may: 5, jun: 6,
  jul: 7, aug: 8, sep: 9, oct: 10, nov: 11, dec: 12
};
// Common auditor spellings that do not start with the standard 3 letters
const MONTH_ALIASES = { sept: 9, agu: 8, agust: 8, octo: 10, nove: 11, decm: 12 };

const MIN_YEAR = 2025;

function buildDate(year, month, day, opts = {}) {
  if (!Number.isInteger(year) || !Number.isInteger(month) || !Number.isInteger(day)) return null;
  if (month < 1 || month > 12 || day < 1 || day > 31) return null;
  const d = new Date(Date.UTC(year, month - 1, day));
  if (d.getUTCFullYear() !== year || d.getUTCMonth() !== month - 1 || d.getUTCDate() !== day) return null; // 31/02 etc.
  const iso = `${year}-${String(month).padStart(2, "0")}-${String(day).padStart(2, "0")}`;
  if (year < MIN_YEAR) return null;
  const today = opts.today || new Date();
  const maxIso = new Date(today.getTime() + 24 * 3600 * 1000).toISOString().slice(0, 10);
  if (iso > maxIso) return null; // audit dates cannot be in the future
  return { iso, year, month, day };
}

// No year written: use the latest year that does not put the date in the future
function buildDateNoYear(month, day, opts = {}) {
  const y = (opts.today || new Date()).getUTCFullYear();
  return buildDate(y, month, day, opts) || buildDate(y - 1, month, day, opts);
}

function monthFromText(txt) {
  const t = txt.toLowerCase().replace(/[^a-z]/g, "");
  if (MONTH_ALIASES[t]) return MONTH_ALIASES[t];
  return MONTHS[t.slice(0, 3)] || null;
}

function excelSerialToParts(num) {
  // Excel serial (1900 date system). 25569 = 1970-01-01. Whole days only.
  const ms = Math.round(num) * 86400 * 1000 - 25569 * 86400 * 1000;
  const d = new Date(ms);
  return [d.getUTCFullYear(), d.getUTCMonth() + 1, d.getUTCDate()];
}

function normalizeDate(raw, opts = {}) {
  if (raw === undefined || raw === null || raw === "") return null;

  if (raw instanceof Date) {
    if (isNaN(raw.getTime())) return null;
    // SheetJS cellDates gives local-midnight Dates; +12h keeps the calendar day across time zones
    const adj = new Date(raw.getTime() + 12 * 3600 * 1000);
    return buildDate(adj.getUTCFullYear(), adj.getUTCMonth() + 1, adj.getUTCDate(), opts);
  }

  if (typeof raw === "number") {
    if (raw > 30000 && raw < 60000) return buildDate(...excelSerialToParts(raw), opts);
    return null;
  }

  let s = String(raw).trim().toLowerCase();
  if (/^\d+(\.\d+)?$/.test(s)) {
    const n = parseFloat(s);
    return n > 30000 && n < 60000 ? buildDate(...excelSerialToParts(n), opts) : null;
  }

  s = s.replace(/^[^0-9a-z]+/, "");
  s = s.replace(/^[a-z]+(?=\d{1,2}[\/\-.])/, ""); // stray leading letter, e.g. "v21/11/2026"
  s = s.replace(/\s*([\/\-.])\s*/g, "$1");        // "13/ 10/26" -> "13/10/26"
  s = s.replace(/[.,]+$/, "").trim();              // "12 sept." -> "12 sept"

  // ISO yyyy-mm-dd (also accepts a time part)
  let m = s.match(/^(\d{4})-(\d{1,2})-(\d{1,2})(?:[t\s].*)?$/);
  if (m) return buildDate(+m[1], +m[2], +m[3], opts);

  // dd/mm/yyyy, dd-mm-yy, dd.mm.yyyy (team convention is day first)
  m = s.match(/^(\d{1,2})[\/\-.](\d{1,2})[\/\-.](\d{2}|\d{4})$/);
  if (m) {
    let y = +m[3];
    if (m[3].length === 2) y += 2000;
    return buildDate(y, +m[2], +m[1], opts);
  }

  // "27th aug", "3rd sept 2026", "26-sep-26", "12 sept"
  m = s.match(/^(\d{1,2})(?:st|nd|rd|th)?[\s\-]*([a-z]+)[\s\-,]*(\d{2}|\d{4})?$/);
  if (m) {
    const month = monthFromText(m[2]);
    if (!month) return null;
    if (!m[3]) return buildDateNoYear(month, +m[1], opts);
    let y = +m[3];
    if (m[3].length === 2) y += 2000;
    return buildDate(y, month, +m[1], opts);
  }

  // "aug 27", "august 27 2026"
  m = s.match(/^([a-z]+)[\s\-]*(\d{1,2})(?:st|nd|rd|th)?[\s,]*(\d{4})?$/);
  if (m) {
    const month = monthFromText(m[1]);
    if (!month) return null;
    if (!m[3]) return buildDateNoYear(month, +m[2], opts);
    return buildDate(+m[3], month, +m[2], opts);
  }

  return null;
}

// Section 3.4: week partitioning
function weekOfMonth(day) {
  if (day <= 7) return "Week 1";
  if (day <= 14) return "Week 2";
  if (day <= 21) return "Week 3";
  return "Week 4";
}

// Section 3.3: confusion matrix cell for a verdict pair (Pass is the positive class)
function outcome(auto, manual) {
  if (auto === "P" && manual === "P") return "true_pass";
  if (auto === "F" && manual === "F") return "true_fail";
  if (auto === "F" && manual === "P") return "false_fail";
  if (auto === "P" && manual === "F") return "false_pass";
  if (auto === "N" && manual === "N") return "na_agree";
  if (auto === "N" || manual === "N") return "na_mismatch";
  return "blank";
}

// Threshold comparisons on rates use 4 decimal places (0.01pp) so floating
// point noise (0.95 - 0.90 = 0.04999...) cannot flip a status.
function round4(x) {
  return Math.round(x * 10000) / 10000;
}
function gte(a, b) {
  return round4(a) >= round4(b);
}
function lt(a, b) {
  return round4(a) < round4(b);
}

module.exports = { VERDICT, normalizeVerdict, normalizeDate, weekOfMonth, outcome, round4, gte, lt };
