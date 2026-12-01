// Gzip without extra packages.
// - jsonGzip: compresses JSON responses over 8 KB when the browser accepts gzip.
// - staticGzip: serves .html, .js and .css from public/ gzipped, cached in memory per file version.
const zlib = require("zlib");
const fs = require("fs");
const path = require("path");

const acceptsGzip = req => /\bgzip\b/.test(String(req.headers["accept-encoding"] || ""));

function jsonGzip(req, res, next) {
  const json = res.json.bind(res);
  res.json = body => {
    const text = JSON.stringify(body);
    if (!acceptsGzip(req) || text.length < 8192 || res.headersSent) return json(body);
    const gz = zlib.gzipSync(text, { level: 4 });
    res.setHeader("Content-Type", "application/json; charset=utf-8");
    res.setHeader("Content-Encoding", "gzip");
    res.setHeader("Vary", "Accept-Encoding");
    res.setHeader("Content-Length", gz.length);
    res.end(gz);
    return res;
  };
  next();
}

function staticGzip(dir) {
  const cache = new Map(); // file -> { mtimeMs, gz, type }
  const TYPES = { ".html": "text/html; charset=utf-8", ".js": "application/javascript; charset=utf-8", ".css": "text/css; charset=utf-8" };
  return (req, res, next) => {
    if (req.method !== "GET" || !acceptsGzip(req)) return next();
    const rel = req.path === "/" ? "/index.html" : req.path;
    const ext = path.extname(rel).toLowerCase();
    if (!TYPES[ext]) return next();
    const file = path.join(dir, path.normalize(rel));
    if (!file.startsWith(dir)) return next();
    let st;
    try { st = fs.statSync(file); } catch (e) { return next(); }
    if (!st.isFile()) return next();
    let hit = cache.get(file);
    if (!hit || hit.mtimeMs !== st.mtimeMs) {
      hit = { mtimeMs: st.mtimeMs, gz: zlib.gzipSync(fs.readFileSync(file), { level: 9 }), type: TYPES[ext] };
      cache.set(file, hit);
    }
    res.setHeader("Content-Type", hit.type);
    res.setHeader("Content-Encoding", "gzip");
    res.setHeader("Vary", "Accept-Encoding");
    res.setHeader("Cache-Control", ext === ".html" ? "no-cache" : "public, max-age=300");
    res.setHeader("Content-Length", hit.gz.length);
    res.end(hit.gz);
  };
}

module.exports = { jsonGzip, staticGzip };
