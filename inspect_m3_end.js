const xlsx = require('xlsx');
const wb = xlsx.readFile('C:/Users/Admin/Downloads/CRM audit sheet - O1 to O4 (1).xlsx');

const ws = wb.Sheets['Month 3 - Accuracy'];
const rows = xlsx.utils.sheet_to_json(ws, { header: 1 });
for (let i = 766; i < Math.min(rows.length, 850); i++) {
  const r = rows[i];
  if (!r) continue;
  const nonNull = r.filter(x => x !== null && x !== undefined && x !== '');
  if (nonNull.length > 0) {
    console.log(`Row ${i}:`, nonNull.slice(0, 8));
  }
}
