const XLSX = require('xlsx');
const path = require('path');

const filePath = path.join(__dirname, '..', 'downloads', 'Presales_live.xlsx');
const wb = XLSX.readFile(filePath);
console.log('Sheets in live Presales:', wb.SheetNames);

const sheetName = 'Presales - Male (1)';
const ws = wb.Sheets[sheetName];
const rows = XLSX.utils.sheet_to_json(ws, { header: 1, defval: '' });
console.log('Total rows in Presales - Male (1):', rows.length);

const subHeaders = rows[1];
const dateCol = subHeaders.findIndex(c => String(c).trim().toUpperCase() === 'DATE');
const callIdCol = subHeaders.findIndex(c => String(c).trim().toUpperCase() === 'CALL ID');
const qaNameCol = subHeaders.findIndex(c => String(c).trim().toUpperCase() === 'QA NAME');

console.log({ dateCol, callIdCol, qaNameCol });

// Let's inspect every row from row 2
const dateGroups = {};
let totalWithCallId = 0;
let totalWithDate = 0;
let rows25plus = [];

for (let r = 2; r < rows.length; r++) {
  const row = rows[r];
  const rawDate = row[dateCol];
  const callId = row[callIdCol];
  const qa = row[qaNameCol];
  if (callId) totalWithCallId++;
  if (rawDate) totalWithDate++;
  
  if (!callId && !rawDate) continue;

  const dStr = String(rawDate).trim();
  dateGroups[dStr] = (dateGroups[dStr] || 0) + 1;

  // Let's see if date is 25th Nov onwards
  // In serial: 46351 is Nov 25, 46352 is Nov 26, 46353 is Nov 27, 46354 is Nov 28, 46355 is Nov 29, 46356 is Nov 30
  if (dStr >= '46351' || dStr.includes('25') || dStr.includes('26') || dStr.includes('27') || dStr.includes('28') || dStr.includes('29') || dStr.includes('30')) {
    rows25plus.push({
      r,
      rawDate,
      callId,
      qa,
      hasCallId: !!callId
    });
  }
}

console.log('totalWithCallId:', totalWithCallId);
console.log('totalWithDate:', totalWithDate);
console.log('dateGroups:', dateGroups);
console.log('rows25plus count:', rows25plus.length);
console.log('rows25plus with callId count:', rows25plus.filter(x => x.hasCallId).length);
console.log('rows25plus WITHOUT callId count:', rows25plus.filter(x => !x.hasCallId).length);

// Also let's inspect the sheet `Accuray - Presales Male`
const accSheet = wb.Sheets['Accuray - Presales Male'];
if (accSheet) {
  const accRows = XLSX.utils.sheet_to_json(accSheet, { header: 1, defval: '' });
  console.log('\n--- Accuray - Presales Male (first 15 rows, 6 cols) ---');
  for (let r = 0; r < Math.min(15, accRows.length); r++) {
    console.log(`Row ${r}:`, accRows[r].slice(0, 6));
  }
}
