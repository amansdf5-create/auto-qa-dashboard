const path = require("path");
const XLSX = require("xlsx");

const filePath = path.join(__dirname, "../downloads/Presales.xlsx");
const wb = XLSX.readFile(filePath);
const ws = wb.Sheets["Presales - Male (1)"];
const raw = XLSX.utils.sheet_to_json(ws, { header: 1 });

console.log("Row 0:", raw[0].slice(0, 10));
console.log("Row 1:", raw[1].slice(0, 10));
console.log("Row 2:", raw[2].slice(0, 10));
console.log("Row 3:", raw[3].slice(0, 10));

let dateCol = -1;
let callIdCol = -1;
let qaCol = -1;
let ahtCol = -1;

for (let c = 0; c < Math.min(12, raw[0].length); c++) {
  const h0 = String(raw[0][c] || "").trim().toLowerCase();
  if (callIdCol === -1 && (h0 === "call id" || h0 === "callid" || (h0.includes("call") && h0.includes("id")))) callIdCol = c;
  if (dateCol === -1 && (h0 === "date" || /\bdate\b/i.test(h0))) dateCol = c;
  if (qaCol === -1 && (h0.includes("qa") || h0.includes("auditor"))) qaCol = c;
  if (ahtCol === -1 && (h0 === "aht" || /\baht\b/i.test(h0))) ahtCol = c;
}

console.log("After row 0 check:", { dateCol, callIdCol, qaCol, ahtCol });

for (let c = 0; c < Math.min(12, raw[1].length); c++) {
  const h1 = String(raw[1][c] || "").trim().toLowerCase();
  if (dateCol === -1 && (h1 === "date" || /\bdate\b/i.test(h1))) dateCol = c;
  if (callIdCol === -1 && (h1 === "call id" || (h1.includes("call") && h1.includes("id")))) callIdCol = c;
  if (qaCol === -1 && (h1.includes("qa") || h1.includes("auditor"))) qaCol = c;
  if (ahtCol === -1 && (h1 === "aht" || /\baht\b/i.test(h1))) ahtCol = c;
}

console.log("After row 1 check:", { dateCol, callIdCol, qaCol, ahtCol });
