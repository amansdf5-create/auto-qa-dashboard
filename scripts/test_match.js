const XLSX = require('xlsx');
const path = require('path');

const filePath = path.join(__dirname, '..', 'downloads', 'Presales_live.xlsx');
const wb = XLSX.readFile(filePath);
const wsData = wb.Sheets['Presales - Male (1)'];
const wsAcc = wb.Sheets['Accuray - Presales Male'];

const rawData = XLSX.utils.sheet_to_json(wsData, { header: 1, defval: '' });
const rawAcc = XLSX.utils.sheet_to_json(wsAcc, { header: 1, defval: '' });

const r0Data = rawData[0];
const r0Acc = rawAcc[0];

console.log('Accuray C$1 (col 2):', r0Acc[2]);
console.log('Data row 0 index of', r0Acc[2], ':', r0Data.indexOf(r0Acc[2]));

console.log('\nLet us check all params in r0Acc:');
for (let c = 2; c < r0Acc.length; c++) {
  const p = r0Acc[c];
  if (!p) continue;
  const matchIdx = r0Data.findIndex(x => String(x).trim() === String(p).trim());
  console.log(`Acc col ${c} [${p}] -> Data col ${matchIdx} (Excel col ${matchIdx+1}): auto="${rawData[1][matchIdx]}", manual="${rawData[1][matchIdx+1]}"`);
}
