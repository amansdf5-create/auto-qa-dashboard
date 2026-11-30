const fs = require("fs");
const path = require("path");
const XLSX = require("xlsx");

async function inspectPresales() {
  const url = "https://docs.google.com/spreadsheets/d/1Djk5-jEOI95zB6sZdgMZZB4-69YYEktcHqeRzWfuJ0A/export?format=xlsx";
  console.log("Fetching Presales sheet...");
  const res = await fetch(url, { headers: { "User-Agent": "Mozilla/5.0" }, redirect: "follow" });
  console.log("Status:", res.status);
  if (!res.ok) {
    console.log("Error:", await res.text());
    return;
  }
  const buf = Buffer.from(await res.arrayBuffer());
  const savePath = path.join(__dirname, "..", "downloads", "Presales.xlsx");
  fs.writeFileSync(savePath, buf);
  console.log("Saved to", savePath, "size:", buf.length);
  
  const wb = XLSX.readFile(savePath, { cellFormula: false, cellDates: true });
  console.log("Sheet Names:", wb.SheetNames);
  for (const s of wb.SheetNames) {
    const ws = wb.Sheets[s];
    const data = XLSX.utils.sheet_to_json(ws, { header: 1 });
    console.log(`\n--- Sheet "${s}": ${data.length} rows ---`);
    if (data.length > 0) console.log("Row 0:", data[0].slice(0, 15));
    if (data.length > 1) console.log("Row 1:", data[1].slice(0, 15));
    if (data.length > 2) console.log("Row 2:", data[2].slice(0, 15));
  }
}

inspectPresales().catch(console.error);
