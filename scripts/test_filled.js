const XLSX = require('xlsx');
const path = require('path');

const filePath = path.join(__dirname, '..', 'downloads', 'Presales.xlsx');
const wb = XLSX.readFile(filePath);
const ws = wb.Sheets['Presales - Male (1)'];
const rows = XLSX.utils.sheet_to_json(ws, { header: 1, defval: '' });

// Check how many non-empty parameter cells row 173 has vs other rows
for (let r = 79; r < rows.length; r++) {
  const row = rows[r];
  if (!row[2]) continue; // Call ID
  let filledCount = 0;
  for (let c = 4; c < row.length; c += 2) {
    if (String(row[c]).trim() !== '' || String(row[c+1]).trim() !== '') {
      filledCount++;
    }
  }
  if (filledCount < 5 || r > 157) {
    console.log(`Excel row ${r + 1} (Call ${row[2]}): ${filledCount} filled parameters`);
  }
}
