const path = require("path");
const XLSX = require("xlsx");

const filePath = path.join(__dirname, "../downloads/Presales.xlsx");
const wb = XLSX.readFile(filePath, { cellFormula: true });
const ws = wb.Sheets["Accuray - Presales Male"];

for (let r = 1; r <= 15; r++) {
  console.log(`Row ${r}: B = "${ws["B" + r] ? ws["B" + r].v : ""}", C = "${ws["C" + r] ? ws["C" + r].v : ""}", formula = "${ws["C" + r] ? ws["C" + r].f : ""}"`);
}
