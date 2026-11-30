const XLSX = require('xlsx');
const path = require('path');

const filePath = path.join(__dirname, '..', 'downloads', 'Presales_live.xlsx');
const wb = XLSX.readFile(filePath);
const ws = wb.Sheets['Presales - Male (1)'];
const rows = XLSX.utils.sheet_to_json(ws, { header: 1, defval: '' });

console.log('Row 80 (Excel 1-based index 80 is array index 79):');
console.log('Array index 78 (Excel row 79):', rows[78].slice(0, 5));
console.log('Array index 79 (Excel row 80):', rows[79].slice(0, 5));
console.log('Array index 80 (Excel row 81):', rows[80].slice(0, 5));
console.log('Array index 157 (Excel row 158):', rows[157].slice(0, 5));

let countValidIn80to158 = 0;
const dateCounts = {};
for (let r = 79; r <= 157; r++) { // Excel rows 80 to 158
  const row = rows[r];
  const dateVal = row[0];
  const callId = row[2];
  if (dateVal || callId) {
    countValidIn80to158++;
    const s = String(dateVal);
    dateCounts[s] = (dateCounts[s] || 0) + 1;
  }
}
console.log('Total valid rows in Excel 80:158:', countValidIn80to158);
console.log('Date breakdown in 80:158:', dateCounts);
