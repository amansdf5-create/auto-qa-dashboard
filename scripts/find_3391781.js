const XLSX = require('xlsx');
const path = require('path');

const filePath = path.join(__dirname, '..', 'downloads', 'Presales.xlsx');
const wb = XLSX.readFile(filePath);
const ws = wb.Sheets['Presales - Male (1)'];
const rows = XLSX.utils.sheet_to_json(ws, { header: 1, defval: '' });

console.log('Searching for d764-6ae90971-vce-3391781:');
for (let r = 0; r < rows.length; r++) {
  if (rows[r][2] === 'd764-6ae90971-vce-3391781') {
    console.log(`Found in Excel row ${r + 1}:`);
    const nonEmpties = rows[r].map((v, i) => v !== '' ? `${i}:${v}` : null).filter(Boolean);
    console.log('Non-empty cols:', nonEmpties.join(' | '));
  }
}
