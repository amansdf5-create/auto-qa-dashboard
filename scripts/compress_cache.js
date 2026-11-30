const zlib = require("zlib");
const fs = require("fs");
const path = require("path");

const srcPath = path.join(__dirname, "..", "downloads", "parsed_segments_cache.json");
const destPath = path.join(__dirname, "..", "server", "compact_cache.json.gz");

console.log("Reading raw parsed cache from:", srcPath);
const t0 = Date.now();
const raw = fs.readFileSync(srcPath);
console.log(`Read ${(raw.length / 1024 / 1024).toFixed(2)} MB uncompressed.`);

const compressed = zlib.gzipSync(raw, { level: 9 });
fs.writeFileSync(destPath, compressed);
console.log(`Saved ${(compressed.length / 1024 / 1024).toFixed(2)} MB gzip compressed to: ${destPath} in ${Date.now() - t0} ms`);

const t1 = Date.now();
const decomp = JSON.parse(zlib.gunzipSync(fs.readFileSync(destPath)).toString("utf-8"));
console.log(`Verified decompression: ${Object.keys(decomp).length} segments loaded in ${Date.now() - t1} ms`);
