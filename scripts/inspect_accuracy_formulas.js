const path = require("path");
const XLSX = require("xlsx");

const filePath = path.join(__dirname, "../downloads/Presales.xlsx");
const wb = XLSX.readFile(filePath, { cellFormula: true });
const ws = wb.Sheets["Accuray - Presales Male"];
if (!ws) {
  console.log("No sheet 'Accuray - Presales Male'");
  process.exit(0);
}

const raw = XLSX.utils.sheet_to_json(ws, { header: 1, raw: false });
console.log("Accuray - Presales Male rows:", raw.length);
for (let i = 0; i < Math.min(25, raw.length); i++) {
  if (raw[i] && raw[i].length > 0) {
    console.log(`Row ${i}:`, raw[i].slice(0, 15));
  }
}

// Find formulas in cells
console.log("\nSample cell formulas:");
for (const cellAddress in ws) {
  if (cellAddress.startsWith("!")) continue;
  const cell = ws[cellAddress];
  if (cell && cell.f) {
    console.log(`${cellAddress}: formula = ${cell.f}, value = ${cell.v}`);
  }
}
