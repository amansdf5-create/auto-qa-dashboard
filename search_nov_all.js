const xlsx = require('xlsx');
const wb = xlsx.readFile('C:/Users/Admin/Downloads/CRM audit sheet - O1 to O4 (1).xlsx');

for (const s of wb.SheetNames) {
  const ws = wb.Sheets[s];
  const rows = xlsx.utils.sheet_to_json(ws, { header: 1 });
  for (let i = 0; i < rows.length; i++) {
    const r = rows[i];
    if (!r) continue;
    const str = r.join('\t');
    if (/nov/i.test(str) && /mtd/i.test(str)) {
      console.log(`Sheet [${s}] row ${i}:`);
      console.log('  Line 0:', str.substring(0, 100));
      if (rows[i+1]) console.log('  Line 1:', (rows[i+1] || []).slice(0, 10).join('\t'));
      if (rows[i+2]) console.log('  Line 2:', (rows[i+2] || []).slice(0, 10).join('\t'));
    }
  }
}
