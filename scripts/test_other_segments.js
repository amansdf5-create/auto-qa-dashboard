async function testOtherSegments() {
  const segs = ['o1-male', 'o5-male', 'pc-male', 'pc-female'];
  for (const s of segs) {
    const res = await fetch(`http://localhost:5000/api/segment/${s}/full`);
    const data = await res.json();
    console.log(`\nSegment [${s}]: totalCalls = ${data.calls.length}, params = ${data.parameters.length}, auditors = ${data.auditors.length}`);
    const sampleDates = [...new Set(data.calls.map(c => c[1]).filter(Boolean))].slice(-5);
    console.log(`  Sample dates:`, sampleDates);
  }
}

testOtherSegments().catch(console.error);
