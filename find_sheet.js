const xlsx = require('xlsx');
const wb = xlsx.readFile('C:/Users/Admin/Downloads/CRM audit sheet - O1 to O4 (1).xlsx');
for (const s of wb.SheetNames) {
  const ws = wb.Sheets[s];
  const rows = xlsx.utils.sheet_to_json(ws, { header: 1 });
  for (let i = 0; i < rows.length; i++) {
    const r = rows[i];
    if (r && r.includes('TruePass') && (r.includes(217) || r.includes('217'))) {
      console.log(`MATCH in sheet [${s}] row ${i}:`, r.slice(0, 10));
      // print previous 3 rows and next 10 rows
      for (let j = Math.max(0, i - 4); j <= Math.min(rows.length - 1, i + 12); j++) {
        console.log(`  Row ${j}:`, (rows[j] || []).slice(0, 15));
      }
    }
  }
}
