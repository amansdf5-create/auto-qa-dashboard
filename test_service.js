const service = require("./server/dataService");
const segs = service.getSegmentsList();
console.log("Segments loaded:", segs.map(s => ({ id: s.id, name: s.name, totalCalls: s.totalCalls, acc: s.overallAccuracy })));
const data = service.querySegment("o1-male", { page: 1, pageSize: 2 });
console.log("O1 Male Summary:", data.summary);
console.log("Sample Vertical Accuracy (first 3 params):", data.verticalAccuracy.slice(0, 3));
console.log("Sample Auditor breakdown:", data.auditorBreakdown.slice(0, 3));
console.log("Sample Date trend:", data.dateTrend.slice(0, 3));
