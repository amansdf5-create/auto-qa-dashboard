const path = require("path");
const ds = require("../server/dataService");

for (const [id, seg] of ds.segments.entries()) {
  if (["o5-male", "o5-female", "pc-male", "pc-female"].includes(id)) {
    const dates = Array.from(seg.calls.values()).map(c => c.date).filter(Boolean);
    const sorted = [...new Set(dates)].sort();
    console.log(`[${id}] Total calls: ${seg.calls.size} | Latest dates: ${sorted.slice(-6).join(", ")}`);
  }
}
