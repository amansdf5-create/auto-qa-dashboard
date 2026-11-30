const XLSX = require('xlsx');
const path = require('path');

const pcMalePath = path.join(__dirname, '..', 'downloads', 'PC_Male.xlsx');
const o1Path = path.join(__dirname, '..', 'downloads', 'crm_audit_o1_to_o4.xlsx');

const wbPC = XLSX.readFile(pcMalePath, { cellDates: true });
console.log('PC Male sheet names:', wbPC.SheetNames);

const wbO1 = XLSX.readFile(o1Path, { cellDates: true });
console.log('O1 sheet names:', wbO1.SheetNames);
