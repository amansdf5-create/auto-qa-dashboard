const path = require('path');
const XLSX = require('xlsx');

const sheets = [
  { name: 'O1-O4', file: path.join(__dirname, '..', 'downloads', 'crm_audit_o1_to_o4.xlsx') },
  { name: 'O5', file: path.join(__dirname, '..', 'downloads', 'O5.xlsx') },
  { name: 'PC_Male', file: path.join(__dirname, '..', 'downloads', 'PC_Male.xlsx') },
  { name: 'PC_Female', file: path.join(__dirname, '..', 'downloads', 'PC_Female.xlsx') },
  { name: 'Presales', file: path.join(__dirname, '..', 'downloads', 'Presales.xlsx') }
];

for (const s of sheets) {
  try {
    const wb = XLSX.readFile(s.file, { cellFormula: false, cellDates: true });
    console.log(`\n=== Checking ${s.name} ===`);
    const sheetNames = wb.SheetNames.slice(0, 3);
    for (const sn of sheetNames) {
      const ws = wb.Sheets[sn];
      const raw = XLSX.utils.sheet_to_json(ws, { header: 1 });
      if (raw.length > 2) {
        // sample row 2 date
        const d = raw[2][0] || raw[2][1];
        console.log(`  Sheet [${sn}]: row 2 date type = ${typeof d}, val =`, d);
      }
    }
  } catch (e) {
    console.error(`Error in ${s.name}:`, e.message);
  }
}
