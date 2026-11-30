const xlsx = require('xlsx');
const wb = xlsx.readFile('C:/Users/Admin/Downloads/CRM audit sheet - O1 to O4 (1).xlsx');

for (const s of wb.SheetNames) {
  const ws = wb.Sheets[s];
  const rows = xlsx.utils.sheet_to_json(ws, { header: 1 });
  for (let i = 0; i < rows.length; i++) {
    const r = rows[i];
    if (r && r[1] === 'TruePass' && r[2] == 217 && r[5] == 255) {
      console.log(`EXACT MATCH in sheet [${s}] at row ${i}:`);
      console.log('Row header / label:', r[0]);
      console.log('Row params (2 rows above):', (rows[i - 2] || []).filter(Boolean));
      console.log('Row:', r.slice(0, 20));
      for (let k = 1; k <= 10; k++) {
        if (rows[i + k]) console.log(`  +${k} [${rows[i + k][1]}]:`, (rows[i + k] || []).slice(0, 10));
      }
    }
  }
}
