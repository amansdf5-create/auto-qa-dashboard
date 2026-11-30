const XLSX = require("xlsx");
const path = require("path");

const filePath = path.join(__dirname, "..", "downloads", "Presales.xlsx");
const wb = XLSX.readFile(filePath, { cellFormula: false, cellDates: true });

console.log("Sheet names:", wb.SheetNames);

for (const s of wb.SheetNames) {
  const ws = wb.Sheets[s];
  const raw = XLSX.utils.sheet_to_json(ws, { header: 1 });
  console.log(`\n========================================`);
  console.log(`SHEET: "${s}" (Rows: ${raw.length})`);
  console.log(`========================================`);
  for (let r = 0; r < Math.min(6, raw.length); r++) {
    const row = raw[r] || [];
    console.log(`Row ${r}:`, row.slice(0, 16));
  }
}
