const XLSX = require('xlsx');
const path = require('path');

const filePath = path.join(__dirname, '..', 'downloads', 'Presales.xlsx');

// 1. Test with cellDates: false
const wbNoDates = XLSX.readFile(filePath, { cellFormula: false, cellDates: false });
const rawNoDates = XLSX.utils.sheet_to_json(wbNoDates.Sheets['Presales - Male (1)'], { header: 1 });
console.log('Without cellDates, raw[79][0]:', rawNoDates[79][0]); // 46351
const ssfFormatted = XLSX.SSF.format("yyyy-mm-dd", rawNoDates[79][0]);
console.log('SSF formatted:', ssfFormatted);

// 2. Test with cellDates: true, but adding 12 hours (or rounding to nearest day)
const wbWithDates = XLSX.readFile(filePath, { cellFormula: false, cellDates: true });
const rawWithDates = XLSX.utils.sheet_to_json(wbWithDates.Sheets['Presales - Male (1)'], { header: 1 });
const dateObj = rawWithDates[79][0];
const adjustedDate = new Date(dateObj.getTime() + 12 * 3600 * 1000);
console.log('Adjusted (+12h) UTC string:', adjustedDate.toISOString().split('T')[0]);
