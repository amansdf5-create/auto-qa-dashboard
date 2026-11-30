const XLSX = require('xlsx');
const path = require('path');

function inspectTab(fileName, sName) {
  const filePath = path.join('C:\\Users\\Admin\\.gemini\\antigravity\\scratch\\crm-audit-dashboard\\downloads', fileName);
  const wb = XLSX.readFile(filePath, { sheetRows: 5 });
  const ws = wb.Sheets[sName];
  if (!ws) {
    console.log(`Tab ${sName} not found in ${fileName}`);
    return;
  }
  const rows = XLSX.utils.sheet_to_json(ws, { header: 1 });
  console.log(`\n======================================================`);
  console.log(`${fileName} -> "${sName}" (${rows.length} rows loaded)`);
  console.log(`======================================================`);
  console.log('Row 0 (first 25 cols):', rows[0]?.slice(0, 25));
  console.log('Row 1 (first 25 cols):', rows[1]?.slice(0, 25));
  console.log('Row 2 (first 25 cols):', rows[2]?.slice(0, 25));
}

inspectTab('PC_Male.xlsx', 'PC Male - Entire Parameter wise');
inspectTab('PC_Male.xlsx', 'Accuracy - 2 (Updated form)');
inspectTab('PC_Female.xlsx', 'Pc Female Accuracy');
inspectTab('O5.xlsx', 'O5+ Male');
inspectTab('O5.xlsx', 'O5+ Female');
