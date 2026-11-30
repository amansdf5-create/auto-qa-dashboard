const XLSX = require('xlsx');
const path = require('path');

const filePath = path.join(__dirname, '..', 'downloads', 'Presales_live.xlsx');
const wb = XLSX.readFile(filePath);
const ws = wb.Sheets['Presales - Male (1)'];
const rows = XLSX.utils.sheet_to_json(ws, { header: 1, defval: '' });

// Check param count for rows 80 to 158
for (let r = 79; r <= 157; r++) {
  const row = rows[r];
  let evaluatedParams = 0;
  for (let c = 4; c < row.length; c += 2) {
    if (row[c] || row[c+1]) evaluatedParams++;
  }
  if (evaluatedParams < 5) {
    console.log(`Excel row ${r+1}: only ${evaluatedParams} parameters evaluated!`);
  }
}

// Check row 173
const row173 = rows[172];
let eval173 = 0;
for (let c = 4; c < row173.length; c += 2) {
  if (row173[c] || row173[c+1]) eval173++;
}
console.log(`Excel row 173: only ${eval173} parameters evaluated!`);
