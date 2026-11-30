const XLSX = require('xlsx');
const path = require('path');

const filePath = path.join(__dirname, '..', 'downloads', 'Presales_live.xlsx');
const wb = XLSX.readFile(filePath);
const ws = wb.Sheets['Presales - Male (1)'];
const rows = XLSX.utils.sheet_to_json(ws, { header: 1, defval: '' });

for (let r = 155; r < 185; r++) {
  const row = rows[r];
  if (!row) continue;
  const nonEmpties = row.map((v, i) => v !== '' ? `${i}:${v}` : null).filter(Boolean);
  if (nonEmpties.length > 0) {
    console.log(`Excel row ${r + 1}:`, nonEmpties.slice(0, 6).join(' | '));
  }
}
