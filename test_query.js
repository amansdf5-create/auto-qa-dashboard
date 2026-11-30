const service = require("./server/dataService");
const r = service.querySegment("o1-male", { startDate: "2026-10-01", endDate: "2026-10-31" });
console.log("Calls in Oct:", r.summary.filteredCallsCount);
const rAll = service.querySegment("o1-male", {});
console.log("Calls in All:", rAll.summary.filteredCallsCount);

const rDDMM = service.querySegment("o1-male", { startDate: "01-10-2026", endDate: "31-10-2026" });
console.log("Calls with DD-MM-YYYY (01-10-2026 to 31-10-2026):", rDDMM.summary.filteredCallsCount);
