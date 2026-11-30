const ds = require('../server/dataService');

function testAll() {
  const segs = ds.getSegmentsList();
  console.log(`\n======================================================`);
  console.log(`TOTAL SEGMENTS DETECTED: ${segs.length}`);
  console.log(`======================================================\n`);

  for (const s of segs) {
    const full = ds.getSegmentFullData(s.id);
    if (!full) {
      console.log(`[ERROR] Segment ${s.id} could not be loaded!`);
      continue;
    }
    const calls = full.calls || [];
    const params = full.parameters || [];
    const months = (full.availableMonths || []).map(m => `${m.label}: ${m.count}`).join(", ");
    
    // Check call integrity
    let validDates = 0;
    let missingDates = 0;
    const auditorCalls = {};
    let totalDisagreements = 0;
    
    for (const c of calls) {
      if (c[1]) validDates++;
      else missingDates++;
      const aud = c[2] || "Unassigned";
      auditorCalls[aud] = (auditorCalls[aud] || 0) + 1;
      totalDisagreements += (c[4] || 0);
    }

    const topAuditors = Object.entries(auditorCalls)
      .sort((a, b) => b[1] - a[1])
      .slice(0, 4)
      .map(([a, count]) => `${a} (${count})`)
      .join(", ");

    console.log(`[SEGMENT] ${s.name} (id: ${s.id})`);
    console.log(`  - Calls: ${calls.length} (Dated: ${validDates}, Undated: ${missingDates})`);
    console.log(`  - Parameters: ${params.length} items`);
    console.log(`  - Overall Agreement: ${s.overallAccuracy}% | Recall: ${s.overallRecall}% | Specificity: ${s.overallSpecificity}%`);
    console.log(`  - Auditors (${Object.keys(auditorCalls).length}): ${topAuditors}`);
    console.log(`  - Months: ${months || 'None detected'}`);
    console.log(`  - Total Disagreements: ${totalDisagreements}\n`);
  }
}

testAll();
