const XLSX = require("xlsx");
const path = require("path");

const filePath = path.join(__dirname, "..", "downloads", "Presales.xlsx");
const wb = XLSX.readFile(filePath, { cellFormula: true });
const ws = wb.Sheets["Accuray - Presales Male"];

const cols = ["A", "B", "C", "D", "E", "F"];
console.log("Cell values and formulas for Rows 1 to 12 in Accuray - Presales Male:");
for (let r = 1; r <= 12; r++) {
  const rowInfo = cols.map(c => {
    const cell = ws[`${c}${r}`];
    if (!cell) return "";
    return `${c}${r}: ${cell.f ? `=${cell.f}` : cell.v}`;
  });
  console.log(`Row ${r}:`, rowInfo.join(" | "));
}
