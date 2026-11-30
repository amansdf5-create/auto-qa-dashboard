const dataService = require('./server/dataService');

const seg = dataService.getSegmentFullData('o3-male');
const novCalls = seg.calls.filter(c => c[1] && c[1] >= '2026-11-01' && c[1] <= '2026-11-30');

console.log('Nov calls count:', novCalls.length);

// Compare all 36 parameters between our engine and the user's pasted data!
const userLines = [
  // User pasted values for TruePass, True Fail, False Fail, FalsePass, Accuracy, Recall, Specificity
];

console.log('Calculating all 36 parameters for O3 Male (Nov 2026)...');
const output = [];

for (let pIdx = 0; pIdx < seg.parameters.length; pIdx++) {
  const p = seg.parameters[pIdx];
  let tp = 0, tf = 0, ff = 0, fp = 0, tna = 0, fna = 0;
  for (const c of novCalls) {
    const tuple = c[6][pIdx];
    if (!tuple) continue;
    const auto = tuple[0];
    const manual = tuple[1];
    if (auto === 1 && manual === 1) tp++;
    else if (auto === 2 && manual === 2) tf++;
    else if (auto === 2 && manual === 1) ff++;
    else if (auto === 1 && manual === 2) fp++;
    else if (auto === 3 && manual === 3) tna++;
    else if ((auto === 3 && (manual === 1 || manual === 2)) || (manual === 3 && (auto === 1 || auto === 2))) fna++;
  }
  const denom = tp + tf + ff + fp;
  const acc = denom > 0 ? ((tp + tf) / denom) * 100 : 0;
  const rec = (tp + ff) > 0 ? (tp / (tp + ff)) * 100 : null;
  const spec = (tf + fp) > 0 ? (tf / (tf + fp)) * 100 : null;

  output.push({
    pIdx: pIdx + 1,
    name: p.name,
    tp, tf, ff, fp, tna, fna,
    acc: Math.round(acc) + '%',
    rec: rec !== null ? Math.round(rec) + '%' : 'N/A',
    spec: spec !== null ? Math.round(spec) + '%' : 'N/A'
  });
}

console.log(output.slice(0, 15));
console.log(output.slice(15, 30));
console.log(output.slice(30));
