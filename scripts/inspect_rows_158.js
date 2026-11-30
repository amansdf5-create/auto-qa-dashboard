const XLSX = require('xlsx');
const path = require('path');

const filePath = path.join(__dirname, '..', 'downloads', 'Presales.xlsx');
const wb = XLSX.readFile(filePath);
const sheet = wb.Sheets['Presales - Male (1)'];
const rows = XLSX.utils.sheet_to_json(sheet, { header: 1, defval: '' });

console.log('Inspecting rows 158 to 180:');
for (let r = 158; r < 185; r++) {
  if (r >= rows.length) break;
  const row = rows[r];
  console.log(`Row ${r}:`, row.slice(0, 8));
}
