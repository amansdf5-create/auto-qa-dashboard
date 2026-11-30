const xlsx = require('xlsx');
const wb = xlsx.readFile('C:/Users/Admin/Downloads/CRM audit sheet - O1 to O4 (1).xlsx');

const targetParams = [
  "Call Opening",
  "Call Closing",
  "Slot Booking",
  "Treatment Update - Regularity/Log and Earn",
  "Treatment Update - Alternative",
  "Probing",
  "False Commitment / Incorrect Information",
  "Overcomplication",
  "Unnecessary/Incomplete Information"
];

for (const s of wb.SheetNames) {
  const ws = wb.Sheets[s];
  const rows = xlsx.utils.sheet_to_json(ws, { header: 1 });
  for (let r = 0; r < Math.min(rows.length, 5); r++) {
    const rowStr = JSON.stringify(rows[r] || []);
    let matchCount = 0;
    for (const tp of targetParams) {
      if (rowStr.toLowerCase().includes(tp.toLowerCase())) matchCount++;
    }
    if (matchCount >= 4) {
      console.log(`Sheet [${s}] row ${r} matched ${matchCount} params:`);
      const matched = (rows[r] || []).filter(Boolean);
      console.log('  Params found:', matched.slice(0, 10));
    }
  }
}
