const xlsx = require('xlsx');
const wb = xlsx.readFile('C:/Users/Admin/Downloads/CRM audit sheet - O1 to O4 (1).xlsx');
console.log('Sheet Names:', wb.SheetNames);
for (const sheetName of wb.SheetNames) {
  const ws = wb.Sheets[sheetName];
  const data = xlsx.utils.sheet_to_json(ws, { header: 1 });
  for (let r = 0; r < Math.min(data.length, 100); r++) {
    const rowStr = JSON.stringify(data[r] || []);
    if (rowStr.includes('NOV- MTD') || rowStr.includes('NOV - MTD') || rowStr.includes('TruePass') || rowStr.includes('True Pass')) {
      console.log(`Found in sheet [${sheetName}] at row ${r}:`, rowStr.substring(0, 150));
    }
  }
}
