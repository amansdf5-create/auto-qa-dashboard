const XLSX = require("xlsx");
const path = require("path");

const filePath = path.join(__dirname, "..", "downloads", "Presales.xlsx");
const wb = XLSX.readFile(filePath, { cellFormula: true });

for (const s of ["Accuray - Presales Male", "Sheet2"]) {
  console.log(`\n======================================================`);
  console.log(`SHEET: ${s}`);
  console.log(`======================================================`);
  const ws = wb.Sheets[s];
  if (!ws) continue;
  const rows = XLSX.utils.sheet_to_json(ws, { header: 1 });
  for (let r = 0; r < Math.min(20, rows.length); r++) {
    const row = rows[r] || [];
    console.log(`Row ${r}:`, row.slice(0, 12));
  }

  console.log(`\nAll Formula Cells in "${s}":`);
  for (const [cell, val] of Object.entries(ws)) {
    if (cell.startsWith("!")) continue;
    if (val && val.f) {
      console.log(`  ${cell}: =${val.f}  => value: ${val.v}`);
    }
  }
}
