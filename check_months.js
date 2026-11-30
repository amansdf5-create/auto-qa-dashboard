const service = require("./server/dataService");
for (const s of service.getSegmentsList()) {
  const seg = service.segments.get(s.id);
  const dates = seg.dates;
  const months = {};
  for (const c of seg.calls) {
    if (c.date) {
      const m = c.date.substring(0, 7);
      months[m] = (months[m] || 0) + 1;
    }
  }
  console.log(`${s.name.padEnd(12, ' ')}: Total ${seg.calls.length} calls | Month counts:`, months);
}
