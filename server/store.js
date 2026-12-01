// Small JSON store for state that users change (transcript-error overrides, custom
// segments, pipeline thresholds, sync status).
// Render's free disk is wiped on every restart or deploy. Set DATA_DIR to a mounted
// persistent disk (Render "Disks") so these changes survive restarts.
const fs = require("fs");
const path = require("path");

const DATA_DIR = process.env.DATA_DIR ? path.resolve(process.env.DATA_DIR) : __dirname;
const UPLOADS_DIR = path.join(DATA_DIR, "uploads");
fs.mkdirSync(UPLOADS_DIR, { recursive: true });

function readJson(name, fallback) {
  const file = path.join(DATA_DIR, name);
  try {
    if (fs.existsSync(file)) return JSON.parse(fs.readFileSync(file, "utf-8"));
  } catch (e) {
    console.error(`[Store] Could not read ${name}: ${e.message}`);
  }
  return fallback;
}

function writeJson(name, value) {
  const file = path.join(DATA_DIR, name);
  const tmp = `${file}.tmp-${process.pid}`;
  try {
    fs.writeFileSync(tmp, JSON.stringify(value, null, 2), "utf-8");
    fs.renameSync(tmp, file);
    return true;
  } catch (e) {
    console.error(`[Store] Could not write ${name}: ${e.message}`);
    return false;
  }
}

function remove(name) {
  try { fs.unlinkSync(path.join(DATA_DIR, name)); } catch (e) { /* already gone */ }
}

const PERSISTENT = Boolean(process.env.DATA_DIR);

module.exports = { DATA_DIR, UPLOADS_DIR, readJson, writeJson, remove, PERSISTENT };
