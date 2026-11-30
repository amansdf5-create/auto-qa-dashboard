const ds = require("../server/dataService");
const path = require("path");

const PRESALES_FILE_PATH = path.join(__dirname, "..", "downloads", "Presales.xlsx");

const parsedNov = ds.parseSheet("Presales - Male (1)", PRESALES_FILE_PATH, {
  id: "presales-male",
  name: "Presales Male",
  category: "Presales",
  gender: "Male"
});

ds.segments.set("presales-male", parsedNov);

const queryResult = ds.querySegment("presales-male", {});
console.log("Presales Male Query Result:");
console.log("  Total Calls:", queryResult.kpis.totalAudits);
console.log("  Auditors:", queryResult.auditorsList);
console.log("  Parameters:", queryResult.verticalAccuracy.length);
console.log("  Overall Accuracy:", queryResult.kpis.overallAccuracy);
console.log("  Overall Recall:", queryResult.kpis.overallRecall);
console.log("  Overall Specificity:", queryResult.kpis.overallSpecificity);
console.log("  Min Date:", queryResult.kpis.dateRange.minDate, "Max Date:", queryResult.kpis.dateRange.maxDate);
