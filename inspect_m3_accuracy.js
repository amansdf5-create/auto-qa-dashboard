const xlsx = require('xlsx');
const wb = xlsx.readFile('C:/Users/Admin/Downloads/CRM audit sheet - O1 to O4 (1).xlsx');

const ws = wb.Sheets['Month 3 - Accuracy'];
const rows = xlsx.utils.sheet_to_json(ws, { header: 1 });
console.log('Total rows in Month 3 - Accuracy:', rows.length);
for (let i = 0; i < rows.length; i++) {
  const r = rows[i];
  if (!r) continue;
  const label = String(r[0] || '').trim();
  const metric = String(r[1] || '').trim();
  if (label || metric) {
    if (label.toLowerCase().includes('nov') || label.toLowerCase().includes('mtd') || metric === 'TruePass') {
      console.log(`Row ${i} [${label}] [${metric}]:`, (r || []).slice(2, 8).join(', '));
    }
  }
}
