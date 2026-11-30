const XLSX = require('xlsx');
const path = require('path');

const filePath = path.join(__dirname, '..', 'downloads', 'Presales_live.xlsx');
const wb = XLSX.readFile(filePath);
const ws = wb.Sheets['Presales - Male (1)'];
const rows = XLSX.utils.sheet_to_json(ws, { header: 1, defval: '' });

console.log('Columns in row 0 & row 1:');
for (let c = 0; c < 20; c++) {
  console.log(`Col ${c}: r0="${rows[0][c]}" | r1="${rows[1][c]}"`);
}
