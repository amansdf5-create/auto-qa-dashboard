const path = require("path");
const XLSX = require("xlsx");

const filePath = path.join(__dirname, "../downloads/Presales.xlsx");
const wb = XLSX.readFile(filePath);
console.log("Sheet names in Presales.xlsx:", wb.SheetNames);

for (const name of wb.SheetNames) {
  const ws = wb.Sheets[name];
  const rows = XLSX.utils.sheet_to_json(ws, { header: 1 });
  console.log(`\nSheet: "${name}" - Total raw rows:`, rows.length);
  
  // Find date column index
  let dateCol = -1;
  let callIdCol = -1;
  const header = rows[1] || [];
  for (let c = 0; c < header.length; c++) {
    const val = String(header[c] || "").toLowerCase().trim();
    if (val === "date" || val.includes("date")) dateCol = c;
    if (val.includes("call") && val.includes("id")) callIdCol = c;
  }
  console.log(`Header found: dateCol=${dateCol}, callIdCol=${callIdCol}`);

  let totalCalls = 0;
  let nov25to30 = 0;
  let datesNov = {};

  for (let r = 2; r < rows.length; r++) {
    const row = rows[r];
    if (!row) continue;
    const rawDate = row[dateCol];
    const callId = row[callIdCol];
    if (!rawDate && !callId) continue;
    totalCalls++;

    let dateStr = "";
    if (typeof rawDate === "number") {
      const d = XLSX.SSF.parse_date_code(rawDate);
      if (d) dateStr = `${d.y}-${String(d.m).padStart(2, "0")}-${String(d.d).padStart(2, "0")}`;
    } else if (rawDate) {
      dateStr = String(rawDate).trim();
    }

    if (dateStr) {
      datesNov[dateStr] = (datesNov[dateStr] || 0) + 1;
      if (dateStr >= "2026-11-25" && dateStr <= "2026-11-30") {
        nov25to30++;
      } else if (dateStr.includes("25") || dateStr.includes("26") || dateStr.includes("27") || dateStr.includes("28") || dateStr.includes("29") || dateStr.includes("30")) {
        // Check text variations
        nov25to30++;
      }
    }
  }

  console.log(`Total audited call rows: ${totalCalls}`);
  console.log(`Calls from 25th to 30th Nov: ${nov25to30}`);
  console.log("Date breakdown:", datesNov);
}

const { DataService } = require("../server/dataService");
const ds = new DataService();
const seg = ds.segments.get("presales-male");
console.log("\n--- In DataService ---");
console.log("Total calls in presales-male:", seg.calls.length);
const novCalls = seg.calls.filter(c => c.date >= "2026-11-25" && c.date <= "2026-11-30");
console.log("Calls 2026-11-25 to 2026-11-30:", novCalls.length);
const countsByDate = {};
for (const c of seg.calls) {
  countsByDate[c.date] = (countsByDate[c.date] || 0) + 1;
}
console.log("Counts by date in seg.calls:", countsByDate);
