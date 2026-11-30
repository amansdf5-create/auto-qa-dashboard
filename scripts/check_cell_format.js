const XLSX = require('xlsx');
const path = require('path');

const filePath = path.join(__dirname, '..', 'downloads', 'Presales_live.xlsx');
const wb = XLSX.readFile(filePath, { cellNF: true, cellDates: true, cellText: true });
const ws = wb.Sheets['Presales - Male (1)'];

console.log('Cell A80 (Excel row 80):', ws['A80']);
console.log('Cell A94 (Excel row 94):', ws['A94']);
console.log('Cell A114 (Excel row 114):', ws['A114']);
console.log('Cell A131 (Excel row 131):', ws['A131']);
console.log('Cell A158 (Excel row 158):', ws['A158']);
