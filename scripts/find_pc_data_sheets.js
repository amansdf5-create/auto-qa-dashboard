const XLSX = require('xlsx');
const path = require('path');

function scanFile(fileName) {
  const filePath = path.join('C:\\Users\\Admin\\.gemini\\antigravity\\scratch\\crm-audit-dashboard\\downloads', fileName);
  const wb = XLSX.readFile(filePath);
  console.log(`\n================================================================`);
  console.log(`SCANNING ${fileName} (${wb.SheetNames.length} tabs)`);
  console.log(`================================================================`);

  for (const sName of wb.SheetNames) {
    const ws = wb.Sheets[sName];
    if (!ws || !ws['!ref']) continue;
    const range = XLSX.utils.decode_range(ws['!ref']);
    const rowCount = range.e.r - range.s.r + 1;
    const colCount = range.e.c - range.s.c + 1;

    // Check first 4 rows for keywords
    const sampleRows = XLSX.utils.sheet_to_json(ws, { header: 1, range: { s: { r: 0, c: 0 }, e: { r: 5, c: Math.min(25, range.e.c) } } });
    let hasCallId = false;
    let hasAutoQA = false;
    let sampleHeader = '';

    for (const row of sampleRows) {
      if (!Array.isArray(row)) continue;
      const str = row.join(' ').toLowerCase();
      if (str.includes('call id') || str.includes('call_id') || str.includes('callid')) hasCallId = true;
      if (str.includes('auto qa') || str.includes('manual qa')) hasAutoQA = true;
    }

    if (hasCallId || (hasAutoQA && rowCount > 20) || rowCount > 200) {
      console.log(`- Tab: "${sName}" | Rows: ${rowCount}, Cols: ${colCount} | hasCallId: ${hasCallId}, hasAutoQA: ${hasAutoQA}`);
      if (sampleRows.length > 0) {
        console.log(`    R0: ${JSON.stringify(sampleRows[0]?.slice(0, 6))}`);
        console.log(`    R1: ${JSON.stringify(sampleRows[1]?.slice(0, 6))}`);
      }
    }
  }
}

scanFile('PC_Male.xlsx');
scanFile('PC_Female.xlsx');
scanFile('O5.xlsx');
