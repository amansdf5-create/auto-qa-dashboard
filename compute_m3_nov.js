const xlsx = require('xlsx');
const wb = xlsx.readFile('C:/Users/Admin/Downloads/CRM audit sheet - O1 to O4 (1).xlsx');

const ws = wb.Sheets['Month 3 - Male '];
const data = xlsx.utils.sheet_to_json(ws, { header: 1 });

const params = [];
for (let col = 4; col < data[0].length; col += 3) {
  const pName = data[0][col];
  if (pName) {
    params.push({ col, name: String(pName).trim() });
  }
}
console.log('Parameters found:', params.length);

function computeForRows(selectedRows, label) {
  console.log(`\n=== Computation for ${label} (${selectedRows.length} rows) ===`);
  const results = [];
  for (const p of params) {
    let tp = 0, tf = 0, ff = 0, fp = 0, tna = 0, fna = 0;
    for (const r of selectedRows) {
      const auto = String(r[p.col] || '').trim().toLowerCase();
      const manual = String(r[p.col + 1] || '').trim().toLowerCase();
      const isErr = String(r[p.col + 2] || '').trim().toLowerCase();

      // Check without transcript error filtering first
      if (auto === 'pass' && manual === 'pass') tp++;
      else if (auto === 'fail' && manual === 'fail') tf++;
      else if (auto === 'fail' && manual === 'pass') ff++;
      else if (auto === 'pass' && manual === 'fail') fp++;
      else if ((auto === 'na' || auto === 'n/a') && (manual === 'na' || manual === 'n/a')) tna++;
      else if ((auto === 'na' || auto === 'n/a') || (manual === 'na' || manual === 'n/a')) fna++;
    }
    const denom = tp + tf + ff + fp;
    const acc = denom > 0 ? ((tp + tf) / denom) * 100 : 0;
    const recall = (tp + ff) > 0 ? (tp / (tp + ff)) * 100 : 0;
    const spec = (tf + fp) > 0 ? (tf / (tf + fp)) * 100 : 0;
    results.push({ name: p.name, tp, tf, ff, fp, tna, fna, acc: acc.toFixed(1), recall: recall.toFixed(1), spec: spec.toFixed(1) });
  }

  console.log('Param 0 (Call Opening):', results[0]);
  console.log('Param 1 (Call Closing):', results[1]);
  console.log('Param 2 (Slot Booking):', results[2]);
  return results;
}

// 1. All November rows
const novAll = [];
for (let r = 2; r < data.length; r++) {
  const row = data[r];
  if (!row || !row[2]) continue;
  let rawDate = row[1];
  let formatted = typeof rawDate === 'number' ? xlsx.SSF.format('yyyy-mm-dd', rawDate) : String(rawDate).trim();
  if (formatted.startsWith('2026-11') || formatted.toLowerCase().includes('nov')) {
    novAll.push(row);
  }
}
computeForRows(novAll, 'All November');

// 2. November rows excluding transcript error === 'yes'
const novNoErr = [];
for (const row of novAll) {
  // check if any param or row has transcript error
  let hasErr = false;
  for (let c = 4; c < row.length; c += 3) {
    const errVal = String(row[c + 2] || '').toLowerCase();
    if (errVal === 'yes' || errVal === 'true' || errVal === '1') {
      hasErr = true;
      break;
    }
  }
  if (!hasErr) novNoErr.push(row);
}
computeForRows(novNoErr, 'November without errors');
