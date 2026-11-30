const XLSX = require('xlsx');
const path = require('path');

const filePath = path.join(__dirname, '..', 'downloads', 'Presales.xlsx');
const wb = XLSX.readFile(filePath);
const ws = wb.Sheets['Presales - Male (1)'];
const rows = XLSX.utils.sheet_to_json(ws, { header: 1, defval: '' });

console.log('Row 172 (Excel 173):', rows[172]);
console.log('Row 171 (Excel 172):', rows[171]);
console.log('Row 173 (Excel 174):', rows[173]);
console.log('Total rows with Call ID after row 158:');
for (let r = 158; r < rows.length; r++) {
  if (rows[r][2]) {
    console.log(`Excel row ${r + 1}:`, rows[r].slice(0, 10));
  }
}
