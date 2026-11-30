const dataService = require('./server/dataService');

const seg = dataService.getSegmentFullData('o3-male');
const calls = seg.calls;
const parameters = seg.parameters;

// Filter for Nov '26
const startDate = '2026-11-01';
const endDate = '2026-11-31';

const filtered = calls.filter(c => c[1] && c[1] >= startDate && c[1] <= endDate);
console.log(`Filtered calls for Nov '26: ${filtered.length}`);

// Compare each parameter's results with the user's pasted data!
const userParam0 = { name: "Call Opening", tp: 217, tf: 22, ff: 38, fp: 32, tna: 0, fna: 0, acc: "77%", rec: "85%", spec: "41%" };
const userParam1 = { name: "Call Closing", tp: 255, tf: 25, ff: 12, fp: 1, tna: 5, fna: 11, acc: "96%", rec: "96%", spec: "96%" };
const userParam2 = { name: "Slot Booking", tp: 5, tf: 0, ff: 0, fp: 0, tna: 303, fna: 0, acc: "100%", rec: "100%", spec: "#DIV/0!" };

// Let's compute with excludeErrors = false (since sheet accuracy tabs calculate raw unless specific error exclusion is configured)
function compute(excludeErrors) {
  console.log(`\n--- Results with excludeErrors = ${excludeErrors} ---`);
  for (let pIdx = 0; pIdx < Math.min(parameters.length, 5); pIdx++) {
    const p = parameters[pIdx];
    let tp = 0, tf = 0, ff = 0, fp = 0, tna = 0, fna = 0;
    for (const c of filtered) {
      const pTuple = c[6][pIdx];
      if (!pTuple) continue;
      const auto = pTuple[0];
      const manual = pTuple[1];
      const isErr = pTuple[2] === 1;
      if (excludeErrors && isErr) continue;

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
    console.log(`Param ${pIdx} [${p.name}]: TP=${tp}, TF=${tf}, FF=${ff}, FP=${fp}, TNA=${tna}, FNA=${fna} | Acc=${acc.toFixed(1)}%, Rec=${rec ? rec.toFixed(1) + '%' : 'N/A'}, Spec=${spec ? spec.toFixed(1) + '%' : 'N/A'}`);
  }
}

compute(false);
compute(true);
