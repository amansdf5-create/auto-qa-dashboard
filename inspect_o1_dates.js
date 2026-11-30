const service = require("./server/dataService");
const seg = service.segments.get("o1-male");
console.log("O1 Male total calls:", seg.calls.length);
console.log("First 15 call dates:", seg.calls.slice(0, 15).map(c => ({ id: c.id, date: c.date, rawDate: c.rawDate })));

const octCalls = seg.calls.filter(c => c.date && c.date.startsWith("2026-10"));
console.log("Oct calls count:", octCalls.length);
console.log("Sample Oct call:", octCalls[0]);
