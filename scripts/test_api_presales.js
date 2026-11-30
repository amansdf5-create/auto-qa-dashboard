async function testApi() {
  const url = 'http://localhost:5000/api/data?segment=presales-male&startDate=2026-11-25&endDate=2026-11-30';
  const res = await fetch(url);
  const data = await res.json();
  console.log('Summary:', data.summary);
  console.log('Date Trend:', data.dateTrend);
  console.log('Confusion Matrix:', data.confusionMatrix);
  console.log('\nTop 4 Vertical Accuracy Parameters:');
  data.verticalAccuracy.slice(0, 4).forEach(p => {
    console.log(`- ${p.name}:`);
    console.log(`  Accuracy: ${p.accuracy}% | Recall: ${p.recall}% | Specificity: ${p.specificity}% | NA Acc: ${p.nacc}%`);
    console.log(`  TP: ${p.truePass}, TF: ${p.trueFail}, FF: ${p.falseFail}, FP: ${p.falsePass}, TNA: ${p.trueNA}, FNA: ${p.falseNA}`);
  });
}

testApi().catch(console.error);
