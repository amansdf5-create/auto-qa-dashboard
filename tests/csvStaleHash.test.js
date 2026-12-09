const test = require("node:test");
const assert = require("node:assert");
const crypto = require("crypto");

// After a Render restart the segment in memory is the snapshot bundled at deploy time, while the
// saved tab hash (kept in the remote store) already matches today's sheet. The sync must still
// rebuild the segment instead of skipping it as "unchanged".
test("CSV sync rebuilds a segment loaded from the bundled snapshot even when the saved hash matches", async () => {
  const ds = require("../server/dataService");
  const sheet = ds.liveSheetList().find(s => s.fileName === "Presales.xlsx");
  const def = ds.allSegmentDefs().find(d => d.fileName === "Presales.xlsx" && d.id === "presales-male");
  const tabName = def.sheetNames[0];
  const csv = [
    "Date,Call ID,QA name,EMPATHY,EMPATHY",
    ",,,Auto QA Status,Manual QA Status",
    "08/12/2026,call-1,QA,Pass,Pass",
    "08/12/2026,call-2,QA,Pass,Fail"
  ].join("\n");
  const hash = crypto.createHash("sha256").update(Buffer.from(csv)).digest("hex");
  const realFetch = global.fetch;
  global.fetch = async url => {
    if (String(url).includes("/htmlview")) {
      const allTabs = ds.allSegmentDefs().filter(d => d.fileName === "Presales.xlsx").flatMap(d => d.sheetNames);
      const tabs = allTabs.concat(["Other"]).map((n, i) => `items.push({name: "${n}", pageUrl: "x?gid=${i + 1}"});`).join("");
      return new Response(`<html>${tabs}</html>`, { status: 200 });
    }
    return new Response(csv, { status: 200, headers: { "content-type": "text/csv" } });
  };
  const old = ds.segments.get(def.id);
  try {
    // Snapshot segment with no 8 December calls, and a saved hash equal to today's CSV
    const snapshot = { ...(old || {}), id: def.id, name: def.name, calls: [], sourceHash: undefined };
    ds.segments.set(def.id, snapshot);
    ds.syncState.tabHashes = { ...(ds.syncState.tabHashes || {}), [def.id]: hash };
    await ds.syncOneSheet(sheet);
    const seg = ds.segments.get(def.id);
    assert.equal(seg.sourceHash, hash);
    assert.notStrictEqual(seg, snapshot, "the snapshot segment was replaced by one built from the sheet");
    // A second sync of the same CSV is skipped (segment already built from it)
    const before = ds.segments.get(def.id);
    await ds.syncOneSheet(sheet);
    assert.strictEqual(ds.segments.get(def.id), before);
  } finally {
    global.fetch = realFetch;
    if (old) ds.segments.set(def.id, old);
  }
});
