const XLSX = require("xlsx");
const path = require("path");

const filePath = path.join(__dirname, "..", "downloads", "Presales.xlsx");
const wb = XLSX.readFile(filePath, { cellFormula: false });

for (const name of ["Presales - Male", "Presales - Male (1)"]) {
  const ws = wb.Sheets[name];
  const data = XLSX.utils.sheet_to_json(ws, { header: 1 });
  const row0 = data[0] || [];
  const row1 = data[1] || [];
  const params = [];
  for (let c = 0; c < row0.length; c++) {
    const val = row0[c];
    if (val && String(val).trim() && !["PARAMETERS", "PARAMETERS "].includes(String(val).trim().toUpperCase())) {
      params.push({ col: c, name: String(val).trim(), autoHeader: row1[c], manualHeader: row1[c+1] });
    }
  }
  console.log(`\nTab: "${name}" - ${params.length} parameters found:`);
  console.log(params);
}
