const xlsx = require('xlsx');
const wb = xlsx.readFile('C:/Users/Admin/Downloads/CRM audit sheet - O1 to O4 (1).xlsx');

const ws = wb.Sheets['Month 3 - Accuracy'];
const rows = xlsx.utils.sheet_to_json(ws, { header: 1 });
for (let i = 615; i <= 630; i++) {
  console.log(`Row ${i}:`, (rows[i] || []).slice(0, 10));
}
