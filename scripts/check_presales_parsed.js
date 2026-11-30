const ds = require('../server/dataService.js');

const presales = ds.segments.get('presales-male');

console.log('Presales segment found:', !!presales);
if (presales) {
  console.log('Total calls parsed:', presales.calls.length);
  const dateCounts = {};
  for (const c of presales.calls) {
    dateCounts[c.date] = (dateCounts[c.date] || 0) + 1;
  }
  console.log('Parsed date counts:', dateCounts);

  // Calls between 2026-11-25 and 2026-11-30:
  const calls25to30 = presales.calls.filter(c => c.date >= '2026-11-25' && c.date <= '2026-11-30');
  console.log('Calls from 2026-11-25 to 2026-11-30:', calls25to30.length);

  // Check unique call IDs
  const callIds = new Set(calls25to30.map(c => c.callId));
  console.log('Unique call IDs from 25 to 30:', callIds.size);

  // Calls with date >= 2026-11-25:
  const calls25plus = presales.calls.filter(c => c.date >= '2026-11-25');
  console.log('Calls >= 2026-11-25:', calls25plus.length);

  // What about calls on Nov 25, 26, 27, 28, 29, 30?
  ['2026-11-25', '2026-11-26', '2026-11-27', '2026-11-28', '2026-11-29', '2026-11-30'].forEach(d => {
    console.log(`  ${d}: ${dateCounts[d] || 0}`);
  });
}
