const xlsx = require('xlsx');
const wb = xlsx.readFile('C:/Users/Admin/Downloads/CRM audit sheet - O1 to O4 (1).xlsx');

const ws = wb.Sheets['Month 3 - Male '];
const data = xlsx.utils.sheet_to_json(ws, { header: 1 });

const months = new Map();
let novRows = [];

for (let r = 2; r < data.length; r++) {
  const row = data[r];
  if (!row || !row[2]) continue;
  let rawDate = row[1];
  let formatted = '';
  if (typeof rawDate === 'number') {
    formatted = xlsx.SSF.format('yyyy-mm-dd', rawDate);
  } else if (rawDate) {
    formatted = String(rawDate).trim();
  }
  const m = formatted.substring(0, 7);
  months.set(m, (months.get(m) || 0) + 1);
  if (m === '2026-11' || formatted.toLowerCase().includes('nov') || rawDate >= 46328) {
    novRows.push({ rowIdx: r, date: formatted, raw: rawDate, row });
  }
}

console.log('Months in Month 3 - Male:', Array.from(months.entries()));
console.log('Total November rows found:', novRows.length);
