const XLSX = require('xlsx');
const path = require('path');

const filePath = path.join(__dirname, '..', 'downloads', 'Presales_live.xlsx');
const wb = XLSX.readFile(filePath, { cellFormula: false, cellDates: true });
const wsData = wb.Sheets['Presales - Male (1)'];
const wsAcc = wb.Sheets['Accuray - Presales Male'];

const rawData = XLSX.utils.sheet_to_json(wsData, { header: 1 });
const rawAcc = XLSX.utils.sheet_to_json(wsAcc, { header: 1, defval: '' });

// Accuray sheet values for "After 25th Improved Version" (rows 97 to 107)
// Headers are in row 0
const accHeaders = rawAcc[0];
const accExpected = {};
for (let c = 2; c < accHeaders.length; c++) {
  const pName = String(accHeaders[c]).trim();
  if (!pName) continue;
  accExpected[pName] = {
    tp: rawAcc[97][c],
    tf: rawAcc[98][c],
    ff: rawAcc[99][c],
    fp: rawAcc[100][c],
    tna: rawAcc[101][c],
    fna: rawAcc[102][c],
    acc: rawAcc[104][c],
    recall: rawAcc[105][c],
    spec: rawAcc[106][c],
    naAcc: rawAcc[107][c]
  };
}

console.log('Parameters in Accuray sheet:', Object.keys(accExpected));

// Now let's calculate from rows 80 to 158 of Presales - Male (1)
// Find parameter columns
const r0 = rawData[0];
const r1 = rawData[1];
const params = [];
for (let c = 0; c < r0.length; c++) {
  const h0 = String(r0[c] || '').trim();
  if (h0 && !['DATE', 'QA NAME', 'CALL ID', 'AHT', 'PARAMETERS'].includes(h0.toUpperCase())) {
    // Check auto and manual col
    let autoCol = -1, manualCol = -1;
    for (let cSub = c; cSub <= c + 3; cSub++) {
      const h1 = String(r1[cSub] || '').trim().toLowerCase();
      if (h1.includes('auto') && h1.includes('qa')) autoCol = cSub;
      if (h1.includes('manual') && h1.includes('qa')) manualCol = cSub;
    }
    if (autoCol !== -1 && manualCol !== -1) {
      params.push({ name: h0, autoCol, manualCol });
    }
  }
}

console.log('\nFound params in Presales - Male (1):', params.map(p => p.name));

function norm(val) {
  if (val === undefined || val === null) return '';
  const s = String(val).trim().toLowerCase();
  if (s.includes('pass')) return 'pass';
  if (s.includes('fail')) return 'fail';
  if (s.includes('na') || s.includes('n/a')) return 'na';
  return s;
}

console.log('\n--- Comparing calculated vs expected for Rows 80 to 158 (71 calls) ---');
for (const p of params) {
  let tp = 0, tf = 0, ff = 0, fp = 0, tna = 0, fna = 0;
  for (let r = 79; r <= 157; r++) { // rows 80 to 158
    const row = rawData[r];
    if (!row[2]) continue; // skip blank spacer rows
    const a = norm(row[p.autoCol]);
    const m = norm(row[p.manualCol]);

    if (a === 'pass' && m === 'pass') tp++;
    else if (a === 'fail' && m === 'fail') tf++;
    else if (a === 'fail' && m === 'pass') ff++;
    else if (a === 'pass' && m === 'fail') fp++;
    else if (a === 'na' && m === 'na') tna++;
    else if ((a === 'na' && (m === 'pass' || m === 'fail')) || (m === 'na' && (a === 'pass' || a === 'fail'))) fna++;
  }

  // Formula as verified from Sheet row 105:
  // Accuracy = (TP + TF + TrueNA) / (TP + TF + FF + FP + TrueNA)
  const denomAcc = tp + tf + ff + fp + tna;
  const calcAcc = denomAcc > 0 ? (tp + tf + tna) / denomAcc : null;

  // Recall = TP / (TP + FF)
  const denomRecall = tp + ff;
  const calcRecall = denomRecall > 0 ? tp / denomRecall : null;

  // Specificity = TF / (TF + FP)
  const denomSpec = tf + fp;
  const calcSpec = denomSpec > 0 ? tf / denomSpec : null;

  // NA Acc = TrueNA / (TrueNA + FalseNA)
  const denomNA = tna + fna;
  const calcNA = denomNA > 0 ? tna / denomNA : null;

  const exp = accExpected[p.name];
  if (exp) {
    const accMatch = calcAcc === exp.acc || Math.abs((calcAcc || 0) - Number(exp.acc)) < 0.0001;
    const recMatch = calcRecall === exp.recall || Math.abs((calcRecall || 0) - Number(exp.recall)) < 0.0001;
    console.log(`Param: [${p.name}]`);
    console.log(`  TP: ${tp} (exp ${exp.tp}) | TF: ${tf} (exp ${exp.tf}) | FF: ${ff} (exp ${exp.ff}) | FP: ${fp} (exp ${exp.fp}) | TNA: ${tna} (exp ${exp.tna}) | FNA: ${fna} (exp ${exp.fna})`);
    console.log(`  Accuracy:    ${calcAcc !== null ? (calcAcc*100).toFixed(2)+'%' : 'N/A'} (expected: ${typeof exp.acc === 'number' ? (exp.acc*100).toFixed(2)+'%' : exp.acc}) -> ${accMatch ? 'MATCH!' : 'DIFF'}`);
    console.log(`  Recall:      ${calcRecall !== null ? (calcRecall*100).toFixed(2)+'%' : 'N/A'} (expected: ${typeof exp.recall === 'number' ? (exp.recall*100).toFixed(2)+'%' : exp.recall}) -> ${recMatch ? 'MATCH!' : 'DIFF'}`);
  }
}
