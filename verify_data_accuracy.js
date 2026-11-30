const XLSX = require("xlsx");
const path = require("path");
const dataService = require("./server/dataService");

const filePath = "C:/Users/Admin/Downloads/CRM audit sheet - O1 to O4 (1).xlsx";
const wb = XLSX.readFile(filePath);

console.log("================================================================================");
console.log("            EXHAUSTIVE DATA CORRECTNESS & ACCURACY AUDIT REPORT                 ");
console.log("================================================================================");

// 1. Compare Month 1 - Male against "Month 1 - Male - Accuracy" sheet
const accWs = wb.Sheets["Month 1 - Male - Accuracy"];
const accData = XLSX.utils.sheet_to_json(accWs, { header: 1 });

// In Month 1 - Male - Accuracy:
// Row 0 has parameter names: Col C is "Call Opening", Col F is "Call Closing", Col I is "Active Listening"
// Row 2 is TruePass, Row 3 is True Fail, Row 4 is False Fail, Row 5 is FalsePass, Row 6 is True na, Row 7 is False na
// Row 9 is Accuracy, Row 10 is Recall, Row 11 is Specificity

// Let's test our service with excludeTranscriptErrors = false (matching Excel formula)
const testUnfiltered = dataService.querySegment("o1-male", { excludeTranscriptErrors: "false" });
const testFiltered = dataService.querySegment("o1-male", { excludeTranscriptErrors: "true" });

console.log("\n[TEST 1] VERIFYING CONFUSION MATRIX & FORMULA METRICS AGAINST EXCEL SHEET");
console.log("--------------------------------------------------------------------------------");

const testParams = [
  { name: "Call Opening", excelColIdx: 2 },
  { name: "Call Closing", excelColIdx: 5 },
  { name: "Active Listening", excelColIdx: 8 },
  { name: "Deflection", excelColIdx: 11 },
  { name: "Appreciation", excelColIdx: 14 }
];

for (const p of testParams) {
  const col = p.excelColIdx;
  const excelTruePass = parseInt(accData[2][col] || 0, 10);
  const excelTrueFail = parseInt(accData[3][col] || 0, 10);
  const excelFalseFail = parseInt(accData[4][col] || 0, 10);
  const excelFalsePass = parseInt(accData[5][col] || 0, 10);
  const excelTrueNA = parseInt(accData[6][col] || 0, 10);
  const excelAcc = parseFloat(accData[9][col] || 0) * 100;
  const excelRecall = parseFloat(accData[10][col] || 0) * 100;
  const excelSpec = parseFloat(accData[11][col] || 0) * 100;

  const ourParamUnfiltered = testUnfiltered.verticalAccuracy.find(x => x.name.toLowerCase().includes(p.name.toLowerCase()));
  const ourParamFiltered = testFiltered.verticalAccuracy.find(x => x.name.toLowerCase().includes(p.name.toLowerCase()));

  console.log(`\nParameter: "${p.name}"`);
  console.log(`  EXCEL FORMULA METRICS:`);
  console.log(`    TruePass: ${excelTruePass} | TrueFail: ${excelTrueFail} | FalseFail: ${excelFalseFail} | FalsePass: ${excelFalsePass} | TrueNA: ${excelTrueNA}`);
  console.log(`    Accuracy: ${excelAcc.toFixed(2)}% | Recall: ${excelRecall.toFixed(2)}% | Specificity: ${excelSpec.toFixed(2)}%`);

  if (ourParamUnfiltered) {
    console.log(`  OUR CALCULATED METRICS (All Calls - No Exclusions):`);
    console.log(`    TruePass: ${ourParamUnfiltered.truePass} | TrueFail: ${ourParamUnfiltered.trueFail} | FalseFail: ${ourParamUnfiltered.falseFail} | FalsePass: ${ourParamUnfiltered.falsePass} | TrueNA: ${ourParamUnfiltered.trueNA}`);
    console.log(`    Accuracy: ${ourParamUnfiltered.accuracy.toFixed(2)}% | Recall: ${ourParamUnfiltered.recall?.toFixed(2)}% | Specificity: ${ourParamUnfiltered.specificity?.toFixed(2)}%`);

    const passMatch = excelTruePass === ourParamUnfiltered.truePass;
    const failMatch = excelTrueFail === ourParamUnfiltered.trueFail;
    const ffMatch = excelFalseFail === ourParamUnfiltered.falseFail;
    const fpMatch = excelFalsePass === ourParamUnfiltered.falsePass;
    const accDiff = Math.abs(excelAcc - ourParamUnfiltered.accuracy);

    console.log(`  => VERIFICATION: Pass Match? ${passMatch ? 'YES (100%)' : 'NO'}, Fail Match? ${failMatch ? 'YES (100%)' : 'NO'}, Accuracy Diff: ${accDiff.toFixed(4)}%`);
  }

  if (ourParamFiltered) {
    console.log(`  OUR METRICS WITH TRANSCRIPT ERRORS EXCLUDED (${ourParamFiltered.transcriptErrors} errors removed):`);
    console.log(`    TruePass: ${ourParamFiltered.truePass} | TrueFail: ${ourParamFiltered.trueFail} | FalseFail: ${ourParamFiltered.falseFail} | FalsePass: ${ourParamFiltered.falsePass}`);
    console.log(`    Adjusted Accuracy: ${ourParamFiltered.accuracy.toFixed(2)}%`);
  }
}

console.log("\n================================================================================");
console.log("            ALL SEGMENTS INTEGRITY & DATA SUMMARY                               ");
console.log("================================================================================");
const segs = dataService.getSegmentsList();
for (const s of segs) {
  console.log(`Segment: ${s.name.padEnd(14, ' ')} | Total Calls: ${String(s.totalCalls).padStart(5, ' ')} | Parameters: ${s.parametersCount} | Auditors: ${s.auditorsCount} | Accuracy: ${s.overallAccuracy}% | Transcript Errors: ${s.transcriptErrorsCount}`);
}
