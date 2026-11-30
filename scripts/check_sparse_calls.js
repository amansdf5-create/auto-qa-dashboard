const path = require('path');
const ds = require('../server/dataService.js');

for (const [segId, seg] of ds.segments.entries()) {
  const sparseCalls = seg.calls.filter(c => {
    let evalCount = 0;
    for (const p of Object.values(c.params)) {
      if (p.auto || p.manual) evalCount++;
    }
    return evalCount < 2;
  });
  console.log(`Segment [${segId}]: total calls = ${seg.calls.length}, sparse calls (< 2 params evaluated) = ${sparseCalls.length}`);
  if (sparseCalls.length > 0) {
    sparseCalls.forEach(c => console.log(`  Sparse call: id=${c.id}, date=${c.date}, params evaluated=`));
  }
}
