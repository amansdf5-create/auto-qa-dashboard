const XLSX = require('xlsx');
const path = require('path');

// Test cleaning and aggregation logic on PC Male
const pcMalePath = path.join(__dirname, '..', 'downloads', 'PC_Male.xlsx');
const wb = XLSX.readFile(pcMalePath, { cellDates: true });
const ws = wb.Sheets['PC Male - Entire Parameter wise'];
const raw = XLSX.utils.sheet_to_json(ws, { header: 1 });

console.log('Total rows in PC Male:', raw.length);

function normalizeVerdict(val) {
  if (val === undefined || val === null) return '';
  let s = String(val).trim().toLowerCase();
  if (s.includes('(')) s = s.split('(')[0].trim();
  s = s.replace(/[^a-z0-9\/\s\-]/g, '');

  if (/^p[ase]{2,}|^p$/i.test(s) || s === 'pass' || s === 'paas' || s === 'psss' || s === 'pss') return 'P';
  if (/^f[aisl]{1,5}$/i.test(s) || s === 'fail' || s === 'fai' || s === 'faill' || s === 'fsil') return 'F';
  if (/^(na|naa|n\/a|n\s+a|ma|n)$/i.test(s)) return 'N';
  return '';
}

function normalizeDate(rawDate) {
  if (!rawDate) return null;
  if (rawDate instanceof Date) {
    const adj = new Date(rawDate.getTime() + 12 * 3600 * 1000);
    return adj.toISOString().split('T')[0];
  }
  let s = String(rawDate).trim().replace(/^[a-zA-Z\s]+(?=\d{1,2}[\/\-\.])/, '');
  const m = s.match(/^(\d{1,2})[\/\-\.](\d{1,2})[\/\-\.](\d{2,4})$/);
  if (m) {
    let y = parseInt(m[3], 10);
    if (y < 100) y += 2000;
    return `${y}-${String(m[2]).padStart(2, '0')}-${String(m[1]).padStart(2, '0')}`;
  }
  return null;
}

// Check parameters in PC Male
const r0 = raw[0];
const r1 = raw[1];
let toneColAuto = -1, toneColMan = -1;
for (let c = 0; c < r0.length; c++) {
  const h0 = String(r0[c] || '').trim();
  if (h0.toLowerCase() === 'tone') {
    toneColAuto = c;
    toneColMan = c + 1;
    break;
  }
}
console.log('Tone cols:', { toneColAuto, toneColMan });

// Check Sep month (2026-09-01 to 2026-09-30)
let tp = 0, tf = 0, ff = 0, fp = 0, na = 0;
for (let r = 2; r < raw.length; r++) {
  const row = raw[r];
  const d = normalizeDate(row[0] || row[1]);
  if (!d || !d.startsWith('2026-09')) continue;

  const a = normalizeVerdict(row[toneColAuto]);
  const m = normalizeVerdict(row[toneColMan]);

  if (a === 'P' && m === 'P') tp++;
  else if (a === 'F' && m === 'F') tf++;
  else if (a === 'F' && m === 'P') ff++;
  else if (a === 'P' && m === 'F') fp++;
  else if (a === 'N' && m === 'N') na++;
}

console.log('PC Male Tone Sep:', { tp, ff, tf, fp, na });
console.log('Recall:', tp / (tp + ff));
console.log('Specificity:', tf / (tf + fp));
console.log('Expected: true_pass 354, false_fail 51, true_fail 81, false_pass 83; recall 87.4%, specificity 49.4%');
