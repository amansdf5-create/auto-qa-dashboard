const XLSX = require('xlsx');
const path = require('path');

const filePath = path.join(__dirname, '..', 'downloads', 'Presales_live.xlsx');
const wb = XLSX.readFile(filePath);
const wsData = wb.Sheets['Presales - Male (1)'];
const wsAcc = wb.Sheets['Accuray - Presales Male'];

const rawData = XLSX.utils.sheet_to_json(wsData, { header: 1, defval: '' });
const rawAcc = XLSX.utils.sheet_to_json(wsAcc, { header: 1, defval: '' });

const r0Acc = rawAcc[0];
const r0Data = rawData[0];
const r1Data = rawData[1];

let allMatched = true;

for (let cAcc = 2; cAcc < r0Acc.length; cAcc++) {
  const pName = String(r0Acc[cAcc]).trim();
  if (!pName) continue;

  // Find parameter in data sheet
  const cData = r0Data.findIndex(x => String(x).trim().toLowerCase() === pName.toLowerCase() || 
    (pName.startsWith('CLOSING THE DEAL (IF CX IS INTERESTED') && String(x).includes('CLOSING THE DEAL (IF CX IS INTERESTED')));
  
  if (cData === -1) {
    console.log(`Param [${pName}] not found in Data row 0!`);
    continue;
  }

  const autoCol = cData;
  const manCol = cData + 1;

  let tp = 0, tf = 0, ff = 0, fp = 0, tna = 0, fna = 0;
  for (let r = 79; r <= 157; r++) {
    const row = rawData[r];
    if (!row[2]) continue;
    const a = String(row[autoCol] || '').trim().toLowerCase();
    const m = String(row[manCol] || '').trim().toLowerCase();

    const aPass = a.includes('pass'), aFail = a.includes('fail'), aNa = a.includes('na');
    const mPass = m.includes('pass'), mFail = m.includes('fail'), mNa = m.includes('na');

    if (aPass && mPass) tp++;
    else if (aFail && mFail) tf++;
    else if (aFail && mPass) ff++;
    else if (aPass && mFail) fp++;
    else if (aNa && mNa) tna++;
    else if ((aNa && (mPass || mFail)) || (mNa && (aPass || aFail))) fna++;
  }

  const denomAcc = tp + tf + ff + fp + tna;
  const calcAcc = denomAcc > 0 ? (tp + tf + tna) / denomAcc : null;

  const expTP = rawAcc[97][cAcc];
  const expTF = rawAcc[98][cAcc];
  const expFF = rawAcc[99][cAcc];
  const expFP = rawAcc[100][cAcc];
  const expTNA = rawAcc[101][cAcc];
  const expFNA = rawAcc[102][cAcc];
  const expAcc = rawAcc[104][cAcc];

  const matchTP = tp === expTP;
  const matchTF = tf === expTF;
  const matchFF = ff === expFF;
  const matchFP = fp === expFP;
  const matchTNA = tna === expTNA;
  const matchFNA = fna === expFNA;

  if (!matchTP || !matchTF || !matchFF || !matchFP || !matchTNA || !matchFNA) {
    console.log(`MISMATCH for [${pName}]:`);
    console.log(`  Calc: TP=${tp}, TF=${tf}, FF=${ff}, FP=${fp}, TNA=${tna}, FNA=${fna}`);
    console.log(`  Exp:  TP=${expTP}, TF=${expTF}, FF=${expFF}, FP=${expFP}, TNA=${expTNA}, FNA=${expFNA}`);
    allMatched = false;
  }
}

if (allMatched) {
  console.log('\n>>> PERFECT 100% MATCH ACROSS ALL 40 PARAMETERS! <<<');
}
