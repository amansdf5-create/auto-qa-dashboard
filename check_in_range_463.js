const dataService = require('./server/dataService');
const seg = dataService.getSegmentFullData('o3-male');
const calls = seg.calls;

let inRange = 0;
const counts = {};
for (const c of calls) {
  const d = c[1];
  if (d && d >= '2026-11-01' && d <= '2026-11-30') {
    inRange++;
    counts[d] = (counts[d] || 0) + 1;
  }
}
console.log('In range 2026-11-01 to 2026-11-30:', inRange);
console.log('Breakdown by date:', counts);

// Now check what calls are in range if we check cDate >= startDate && cDate <= endDate
console.log('\nChecking calls that matched in client:');
const otherDates = [];
for (const c of calls) {
  const d = c[1];
  if (d && d >= '2026-11-01' && d <= '2026-11-30') {
    // matched
  } else if (d && d.includes('11')) {
    otherDates.push(d);
  }
}
console.log('Other dates with 11:', otherDates.slice(0, 10));
