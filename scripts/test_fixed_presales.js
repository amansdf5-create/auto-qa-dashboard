const XLSX = require('xlsx');
const path = require('path');

const filePath = path.join(__dirname, '..', 'downloads', 'Presales.xlsx');
const wb = XLSX.readFile(filePath, { cellFormula: false, cellDates: true });
const raw = XLSX.utils.sheet_to_json(wb.Sheets['Presales - Male (1)'], { header: 1 });

function normalizeDateFixed(rawDate) {
  if (rawDate === undefined || rawDate === null || rawDate === "") return null;
  
  if (rawDate instanceof Date || (typeof rawDate === "object" && typeof rawDate.getFullYear === "function")) {
    // Add 12 hours to avoid timezone shift dropping back to previous day
    const adjusted = new Date(rawDate.getTime() + 12 * 3600 * 1000);
    const yyyy = adjusted.getUTCFullYear();
    const mm = String(adjusted.getUTCMonth() + 1).padStart(2, "0");
    const dd = String(adjusted.getUTCDate()).padStart(2, "0");
    return `${yyyy}-${mm}-${dd}`;
  }

  if (typeof rawDate === "number" || (!isNaN(rawDate) && !isNaN(parseFloat(rawDate)))) {
    const num = parseFloat(rawDate);
    if (num > 30000 && num < 60000) {
      try {
        return XLSX.SSF.format("yyyy-mm-dd", num);
      } catch (e) {
        const date = new Date((num - 25569) * 86400 * 1000 + 12 * 3600 * 1000);
        return date.toISOString().split("T")[0];
      }
    }
  }

  let str = String(rawDate).trim().replace(/^[^0-9a-zA-Z]+/, "");
  const parsedNative = Date.parse(str);
  if (!isNaN(parsedNative) && str.length > 15) {
    const d = new Date(parsedNative);
    const yyyy = d.getFullYear();
    const mm = String(d.getMonth() + 1).padStart(2, "0");
    const dd = String(d.getDate()).padStart(2, "0");
    return `${yyyy}-${mm}-${dd}`;
  }

  const lowerStr = str.toLowerCase();
  const dmyMatch = lowerStr.match(/^(\d{1,2})[\/\-\.](\d{1,2})[\/\-\.](\d{2,4})$/);
  if (dmyMatch) {
    let year = parseInt(dmyMatch[3], 10);
    if (year < 100) year += 2000;
    const month = String(dmyMatch[2]).padStart(2, "0");
    const day = String(dmyMatch[1]).padStart(2, "0");
    return `${year}-${month}-${day}`;
  }

  const textMatch = lowerStr.match(/^(\d{1,2})(?:st|nd|rd|th)?\s+([a-z]+)(?:\s+(\d{4}))?$/);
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

const dateCounts = {};
let countNov25Plus = 0;
for (let r = 2; r < raw.length; r++) {
  const row = raw[r];
  const callId = row[2];
  if (!callId) continue;
  const d = normalizeDateFixed(row[0]);
  dateCounts[d] = (dateCounts[d] || 0) + 1;
  if (d >= '2026-11-25') {
    countNov25Plus++;
  }
}

console.log('Fixed date counts:');
console.log(dateCounts);
console.log('Calls with date >= 2026-11-25:', countNov25Plus);
