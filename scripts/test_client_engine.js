async function testClientEngine() {
  const url = 'http://localhost:5000/api/segment/presales-male/full';
  const res = await fetch(url);
  const data = await res.json();
  console.log('Segment:', data.segment);
  console.log('Total compact calls:', data.calls.length);

  // Filter 2026-11-25 to 2026-11-30:
  // call schema: [id, date, auditor, aht, mismatchCount, hasError, pArr]
  const calls25to30 = data.calls.filter(c => c[1] >= '2026-11-25' && c[1] <= '2026-11-30');
  console.log('Calls from 2026-11-25 to 2026-11-30 in full-data:', calls25to30.length);

  const dateCounts = {};
  for (const c of calls25to30) {
    dateCounts[c[1]] = (dateCounts[c[1]] || 0) + 1;
  }
  console.log('Date breakdown in full-data:', dateCounts);
}

testClientEngine().catch(console.error);
