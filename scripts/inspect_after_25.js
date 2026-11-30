const XLSX = require('xlsx');
const path = require('path');

const filePath = path.join(__dirname, '..', 'downloads', 'Presales_live.xlsx');
const wb = XLSX.readFile(filePath);
const accSheet = wb.Sheets['Accuray - Presales Male'];
const accRows = XLSX.utils.sheet_to_json(accSheet, { header: 1, defval: '' });

console.log('--- Rows 96 to 110 of Accuray - Presales Male ---');
for (let r = 96; r < Math.min(110, accRows.length); r++) {
  console.log(`Row ${r}:`, accRows[r].slice(0, 10));
}
