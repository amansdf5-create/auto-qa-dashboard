const XLSX = require('xlsx');
const wb = XLSX.readFile('C:/Users/Admin/Downloads/CRM audit sheet - O1 to O4 (1).xlsx', { sheetRows: 5 });
for (const sheetName of wb.SheetNames) {
  if (sheetName.toLowerCase().includes('accuracy')) continue;
  const ws = wb.Sheets[sheetName];
  const data = XLSX.utils.sheet_to_json(ws, { header: 1 });
  if (!data || data.length < 3) continue;
  console.log('=== Sheet:', sheetName, '===');
  console.log('Row 0:', data[0].slice(0, 8));
  console.log('Row 1:', data[1].slice(0, 8));
  console.log('Row 2:', data[2].slice(0, 8));
}
