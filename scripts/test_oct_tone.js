const XLSX = require('xlsx');
const path = require('path');

const pcMalePath = path.join(__dirname, '..', 'downloads', 'PC_Male.xlsx');
const wb = XLSX.readFile(pcMalePath, { cellDates: true });
const ws = wb.Sheets['PC Male - Entire Parameter wise'];
const raw = XLSX.utils.sheet_to_json(ws, { header: 1 });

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

// Check Oct month (2026-10-01 to 2026-10-31)
let tp = 0, tf = 0, ff = 0, fp = 0;
for (let r = 2; r < raw.length; r++) {
  const row = raw[r];
  const d = normalizeDate(row[0] || row[1]);
  if (!d || !d.startsWith('2026-10')) continue;

  const a = normalizeVerdict(row[34]);
  const m = normalizeVerdict(row[35]);

  if (a === 'P' && m === 'P') tp++;
  else if (a === 'F' && m === 'F') tf++;
  else if (a === 'F' && m === 'P') ff++;
  else if (a === 'P' && m === 'F') fp++;
}

console.log('PC Male Tone Oct:', { tp, ff, tf, fp });
console.log('Specificity:', tf / (tf + fp));
console.log('Expected: 3.1% (2 true fail, 62 false pass)');
