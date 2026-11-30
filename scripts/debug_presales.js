const XLSX = require('xlsx');
const path = require('path');

const filePath = path.join(__dirname, '..', 'downloads', 'Presales.xlsx');
const wb = XLSX.readFile(filePath);
console.log('Sheets in Presales.xlsx:', wb.SheetNames);

const sheetName = 'Presales - Male (1)';
const sheet = wb.Sheets[sheetName];
const rows = XLSX.utils.sheet_to_json(sheet, { header: 1, defval: '' });
console.log(`Total rows in ${sheetName}:`, rows.length);

// Print headers
console.log('Row 0:', rows[0].slice(0, 10));
console.log('Row 1:', rows[1].slice(0, 10));

// Find column indices
const subHeaders = rows[1];
const dateCol = subHeaders.findIndex(c => String(c).trim().toUpperCase() === 'DATE');
const callIdCol = subHeaders.findIndex(c => String(c).trim().toUpperCase() === 'CALL ID');
const qaNameCol = subHeaders.findIndex(c => String(c).trim().toUpperCase() === 'QA NAME');

console.log({ dateCol, callIdCol, qaNameCol });

// Let's count rows with dates >= 25 Nov
let countTotal = 0;
let countNov25Plus = 0;
const dateCounts = {};

for (let r = 2; r < rows.length; r++) {
  const row = rows[r];
  const rawDate = row[dateCol];
  const callId = row[callIdCol];
  if (!rawDate && !callId) continue;
  countTotal++;
  const dStr = String(rawDate).trim();
  dateCounts[dStr] = (dateCounts[dStr] || 0) + 1;
}

console.log('Total non-empty data rows:', countTotal);
console.log('Date counts (raw):', dateCounts);
