const XLSX = require('xlsx');

function normalizeDate(rawDate) {
  if (!rawDate) return null;
  if (rawDate instanceof Date) {
    const yyyy = rawDate.getFullYear();
    const mm = String(rawDate.getMonth() + 1).padStart(2, "0");
    const dd = String(rawDate.getDate()).padStart(2, "0");
    return `${yyyy}-${mm}-${dd}`;
  }
  if (typeof rawDate === "number" && rawDate > 30000 && rawDate < 60000) {
    try {
      return XLSX.SSF.format("yyyy-mm-dd", rawDate);
    } catch (e) {}
  }
  let str = String(rawDate).trim().replace(/^[^0-9a-zA-Z]+/, "");
  const dmyMatch = str.toLowerCase().match(/^(\d{1,2})[\/\-\.](\d{1,2})[\/\-\.](\d{2,4})$/);
  if (dmyMatch) {
    let year = parseInt(dmyMatch[3], 10);
    if (year < 100) year += 2000;
    const month = String(dmyMatch[2]).padStart(2, "0");
    const day = String(dmyMatch[1]).padStart(2, "0");
    return `${year}-${month}-${day}`;
  }
  const textMatch = str.toLowerCase().match(/^(\d{1,2})(?:st|nd|rd|th)?\s+([a-z]+)(?:\s+(\d{4}))?$/);
  if (textMatch) {
    const day = String(textMatch[1]).padStart(2, "0");
    const monthStr = textMatch[2].substring(0, 3);
    const months = { jan: "01", feb: "02", mar: "03", apr: "04", may: "05", jun: "06", jul: "07", aug: "08", sep: "09", oct: "10", nov: "11", dec: "12" };
    const month = months[monthStr] || "09";
    const year = textMatch[3] ? textMatch[3] : "2026";
    return `${year}-${month}-${day}`;
  }
  return str;
}

const wb = XLSX.readFile('C:/Users/Admin/Downloads/CRM audit sheet - O1 to O4 (1).xlsx');
const defaultDefs = [
  { id: "o1-male", name: "O1 Male", sheetName: "Month 1 - Male" },
  { id: "o1-female", name: "O1 Female", sheetName: "Month 1 - Female Updated" },
  { id: "o2-male", name: "O2 Male", sheetName: "Month 2 - Male " },
  { id: "o2-female", name: "O2 Female", sheetName: "Month 2 - Female updated" },
  { id: "o3-male", name: "O3 Male", sheetName: "Month 3 - Male " },
  { id: "o3-female", name: "O3 Female", sheetName: "Month 3 - Female Updated" },
  { id: "o4-male", name: "O4 Male", sheetName: "Month 4 - Male" },
  { id: "o4-female", name: "O4 Female", sheetName: "Month 4 - Female Updated" }
];

for (const def of defaultDefs) {
  const ws = wb.Sheets[def.sheetName];
  if (!ws) { console.log('MISSING SHEET:', def.sheetName); continue; }
  const raw = XLSX.utils.sheet_to_json(ws, { header: 1 });
  const r0 = raw[0] || [];
  const r1 = raw[1] || [];
  let dateCol = -1, callIdCol = -1, qaCol = -1, ahtCol = -1;

  // Exact or word boundary matching for headers
  for (let c = 0; c < Math.min(10, r0.length); c++) {
    const h0 = String(r0[c] || "").trim().toLowerCase();
    if (callIdCol === -1 && (h0 === "call id" || h0 === "callid" || (h0.includes("call") && h0.includes("id")))) callIdCol = c;
    if (dateCol === -1 && (h0 === "date" || /\bdate\b/i.test(h0))) dateCol = c;
    if (qaCol === -1 && (h0.includes("qa") || h0.includes("auditor"))) qaCol = c;
    if (ahtCol === -1 && (h0 === "aht" || /\baht\b/i.test(h0))) ahtCol = c;
  }
  for (let c = 0; c < Math.min(10, r1.length); c++) {
    const h1 = String(r1[c] || "").trim().toLowerCase();
    if (dateCol === -1 && (h1 === "date" || /\bdate\b/i.test(h1))) dateCol = c;
    if (callIdCol === -1 && (h1 === "call id" || (h1.includes("call") && h1.includes("id")))) callIdCol = c;
    if (qaCol === -1 && (h1.includes("qa") || h1.includes("auditor"))) qaCol = c;
  }

  // Fallbacks: inspect row data
  if (callIdCol === -1) {
    for (let c = 0; c < Math.min(10, r0.length); c++) {
      for (let r = 2; r < Math.min(8, raw.length); r++) {
        const val = String(raw[r] ? raw[r][c] || "" : "");
        if (val.includes("vce-") || /^d\d+-[a-f0-9]+-vce/i.test(val)) {
          callIdCol = c;
          break;
        }
      }
      if (callIdCol !== -1) break;
    }
  }

  if (dateCol === -1) {
    for (let c = 0; c < Math.min(10, r0.length); c++) {
      if (c === callIdCol) continue;
      for (let r = 2; r < Math.min(8, raw.length); r++) {
        const val = raw[r] ? raw[r][c] : null;
        if (val instanceof Date || (typeof val === "number" && val > 40000 && val < 60000)) {
          dateCol = c;
          break;
        }
        if (typeof val === "string" && (val.includes("aug") || val.includes("sep") || val.includes("oct") || /^\d{1,2}[\/\-\.]\d{1,2}/.test(val))) {
          dateCol = c;
          break;
        }
      }
      if (dateCol !== -1) break;
    }
  }

  const sampleDates = [];
  for (let r = 2; r < Math.min(6, raw.length); r++) {
    if (raw[r] && raw[r][dateCol] !== undefined) {
      sampleDates.push(normalizeDate(raw[r][dateCol]));
    }
  }

  console.log(`${def.name}: CallID Col=${callIdCol}, Date Col=${dateCol}, QA Col=${qaCol}, AHT Col=${ahtCol}, Sample Dates: ${sampleDates.join(', ')}`);
}
