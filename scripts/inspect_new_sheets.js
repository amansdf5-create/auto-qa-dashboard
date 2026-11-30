const XLSX = require('xlsx');
const path = require('path');

const files = ['O5.xlsx', 'PC_Male.xlsx', 'PC_Female.xlsx'];
for (const f of files) {
  const filePath = path.join(__dirname, '..', 'downloads', f);
  const wb = XLSX.readFile(filePath, { sheetRows: 10 });
  console.log('====================================');
  console.log('FILE:', f);
  console.log('Sheet Names:', wb.SheetNames);
  for (const sName of wb.SheetNames) {
    const ws = wb.Sheets[sName];
    const rows = XLSX.utils.sheet_to_json(ws, { header: 1 });
    console.log(`\n  Tab: "${sName}" (${rows.length} sample rows)`);
    for (let r = 0; r < Math.min(rows.length, 3); r++) {
      console.log(`    Row ${r}:`, (rows[r] || []).slice(0, 10).map(v => String(v || '').trim()));
    }
  }
  console.log('\n');
}
