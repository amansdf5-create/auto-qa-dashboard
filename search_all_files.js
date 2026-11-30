const fs = require('fs');
const path = require('path');
const xlsx = require('xlsx');

const dirs = [
  'C:/Users/Admin/Downloads',
  'C:/Users/Admin/.gemini/antigravity/scratch/crm-audit-dashboard',
  'C:/Users/Admin/.gemini/antigravity/scratch/crm-audit-dashboard/data'
];

for (const d of dirs) {
  if (!fs.existsSync(d)) continue;
  const files = fs.readdirSync(d).filter(f => f.endsWith('.xlsx'));
  for (const f of files) {
    const full = path.join(d, f);
    try {
      const wb = xlsx.readFile(full);
      for (const s of wb.SheetNames) {
        const ws = wb.Sheets[s];
        const str = JSON.stringify(xlsx.utils.sheet_to_json(ws, { header: 1 }));
        if (str.includes('217') && str.includes('TruePass') && str.includes('Call Opening')) {
          console.log(`FOUND in ${full} -> [${s}]!`);
        }
      }
    } catch (e) {}
  }
}
