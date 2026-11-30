const xlsx = require('xlsx');
const wb = xlsx.readFile('C:/Users/Admin/Downloads/CRM audit sheet - O1 to O4 (1).xlsx');

for (const s of wb.SheetNames) {
  const ws = wb.Sheets[s];
  const rows = xlsx.utils.sheet_to_json(ws, { header: 1 });
  for (let i = 0; i < rows.length; i++) {
    const r = rows[i];
    if (!r) continue;
    const str = r.join('\t');
    if (str.includes('217') && str.includes('255')) {
      console.log(`MATCH in [${s}] row ${i}:`);
      console.log(str.substring(0, 150));
    }
    if (str.includes('NOV- MTD') || str.includes('NOV - MTD') || str.includes('Nov- MTD')) {
      console.log(`NOV-MTD in [${s}] row ${i}:`);
      console.log(str.substring(0, 150));
    }
  }
}
