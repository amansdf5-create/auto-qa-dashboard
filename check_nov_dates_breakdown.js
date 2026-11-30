const xlsx = require('xlsx');
const wb = xlsx.readFile('C:/Users/Admin/Downloads/CRM audit sheet - O1 to O4 (1).xlsx');

const ws = wb.Sheets['Month 3 - Male '];
const data = xlsx.utils.sheet_to_json(ws, { header: 1 });

const dateCounts = {};
for (let r = 2; r < data.length; r++) {
  const row = data[r];
  if (!row || !row[2]) continue;
  let rawDate = row[1];
  let formatted = typeof rawDate === 'number' ? xlsx.SSF.format('yyyy-mm-dd', rawDate) : String(rawDate).trim();
  dateCounts[formatted] = (dateCounts[formatted] || 0) + 1;
}

console.log('All date entries in Month 3 - Male:');
for (const [d, c] of Object.entries(dateCounts)) {
  if (d.includes('11') || d.toLowerCase().includes('nov') || d.includes('2026-11')) {
    console.log(`  ${d}: ${c}`);
  }
}
