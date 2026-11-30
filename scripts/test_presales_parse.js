const CRMDataService = require("../server/dataService");
const path = require("path");

const PRESALES_FILE_PATH = path.join(__dirname, "..", "downloads", "Presales.xlsx");

const parsedNov = CRMDataService.parseSheet("Presales - Male (1)", PRESALES_FILE_PATH, {
  id: "presales-male",
  name: "Presales Male",
  category: "Presales",
  gender: "Male"
});

console.log("Parsed Nov:");
console.log("  Calls count:", parsedNov.calls.size);
console.log("  Parameters count:", parsedNov.parameters.size);
console.log("  Auditors:", [...parsedNov.auditors]);
console.log("  Dates:", [...parsedNov.dates]);
console.log("  Overall Accuracy:", parsedNov.metrics.overallAccuracy);
console.log("  Overall Recall:", parsedNov.metrics.overallRecall);
console.log("  Overall Specificity:", parsedNov.metrics.overallSpecificity);

const parsedOct = CRMDataService.parseSheet("Presales - Male", PRESALES_FILE_PATH, {
  id: "presales-male-oct",
  name: "Presales Male (Oct)",
  category: "Presales",
  gender: "Male"
});

console.log("\nParsed Oct:");
console.log("  Calls count:", parsedOct.calls.size);
console.log("  Parameters count:", parsedOct.parameters.size);
console.log("  Auditors:", [...parsedOct.auditors]);
console.log("  Dates:", [...parsedOct.dates]);
console.log("  Overall Accuracy:", parsedOct.metrics.overallAccuracy);
console.log("  Overall Recall:", parsedOct.metrics.overallRecall);
console.log("  Overall Specificity:", parsedOct.metrics.overallSpecificity);
