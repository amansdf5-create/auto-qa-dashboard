const xlsx = require('xlsx');
const wb = xlsx.readFile('C:/Users/Admin/Downloads/CRM audit sheet - O1 to O4 (1).xlsx');

const ws = wb.Sheets['Month 3 - Male '];
const data = xlsx.utils.sheet_to_json(ws, { header: 1 });
console.log('Month 3 - Male rows:', data.length);
console.log('Row 0 headers:', data[0].slice(0, 15));

// Check dates present in Month 3 - Male
const dates = new Map();
for (let i = 1; i < data.length; i++) {
  const row = data[i];
  if (!row || !row[2]) continue;
  const d = String(row[2]).trim();
  dates.set(d, (dates.get(d) || 0) + 1);
}
console.log('Sample dates in Month 3 - Male:', Array.from(dates.entries()).slice(0, 30));
