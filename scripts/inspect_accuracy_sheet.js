const XLSX = require('xlsx');
const path = require('path');

const filePath = path.join(__dirname, '..', 'downloads', 'Presales_live.xlsx');
const wb = XLSX.readFile(filePath);
const accSheet = wb.Sheets['Accuray - Presales Male'];
const accRows = XLSX.utils.sheet_to_json(accSheet, { header: 1, defval: '' });

for (let r = 0; r < accRows.length; r++) {
  const row = accRows[r];
  const colA = String(row[0]).trim();
  const colB = String(row[1]).trim();
  if (colA || colB === 'Accuracy' || colB === 'True Pass') {
    console.log(`Row ${r}: colA="${colA}" | colB="${colB}" | C=${row[2]} | D=${row[3]} | E=${row[4]}`);
  }
}
