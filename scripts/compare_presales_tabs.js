const XLSX = require("xlsx");
const path = require("path");

const filePath = path.join(__dirname, "..", "downloads", "Presales.xlsx");
const wb = XLSX.readFile(filePath, { cellFormula: false, cellDates: true });

for (const name of ["Presales - Male", "Presales - Male (1)"]) {
  const ws = wb.Sheets[name];
  const data = XLSX.utils.sheet_to_json(ws, { header: 1 });
  const dates = [];
  let validCalls = 0;
  for (let r = 2; r < data.length; r++) {
    const row = data[r];
    if (row && (row[2] || row[1])) {
      if (row[2] && String(row[2]).toLowerCase().includes("call id")) continue;
      validCalls++;
      if (row[0]) dates.push(row[0]);
    }
  }
  console.log(`\nTab: "${name}"`);
  console.log(`  Valid Call Rows: ${validCalls}`);
  console.log(`  Dates Sample (${dates.length}):`, [...new Set(dates.map(d => d instanceof Date ? d.toISOString().slice(0,10) : String(d)))].slice(0, 10));
  console.log(`  Latest Dates:`, [...new Set(dates.map(d => d instanceof Date ? d.toISOString().slice(0,10) : String(d)))].slice(-10));
}
