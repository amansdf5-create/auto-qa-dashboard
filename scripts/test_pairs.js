const XLSX = require('xlsx');
const path = require('path');

const filePath = path.join(__dirname, '..', 'downloads', 'Presales_live.xlsx');
const wb = XLSX.readFile(filePath);
const wsData = wb.Sheets['Presales - Male (1)'];
const rawData = XLSX.utils.sheet_to_json(wsData, { header: 1, defval: '' });

console.log('Counting values in Col 4 (Auto QA) & Col 5 (Manual QA) for rows 80 to 158 (r=79 to 157):');
const counts = {};
for (let r = 79; r <= 157; r++) {
  const row = rawData[r];
  if (!row[2]) continue; // Call ID check
  const autoVal = String(row[4]).trim();
  const manVal = String(row[5]).trim();
  const pair = `${autoVal} | ${manVal}`;
  counts[pair] = (counts[pair] || 0) + 1;
}
console.log('Col 4 & 5 pairs:', counts);
