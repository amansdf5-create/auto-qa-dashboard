const XLSX = require('xlsx');
const path = require('path');

const filePath = path.join(__dirname, '..', 'downloads', 'Presales.xlsx');
const wb = XLSX.readFile(filePath, { cellFormula: false, cellDates: true });
const ws = wb.Sheets['Presales - Male (1)'];

const raw = XLSX.utils.sheet_to_json(ws, { header: 1 });
const cellA80 = raw[79][0]; // Row 80

console.log('raw[79][0]:', cellA80);
console.log('typeof:', typeof cellA80);
console.log('instanceof Date:', cellA80 instanceof Date);
if (cellA80 instanceof Date) {
  console.log('toISOString():', cellA80.toISOString());
  console.log('getFullYear():', cellA80.getFullYear());
  console.log('getMonth():', cellA80.getMonth());
  console.log('getDate():', cellA80.getDate());
  console.log('getUTCDate():', cellA80.getUTCDate());
  console.log('getTimezoneOffset():', cellA80.getTimezoneOffset());
}
