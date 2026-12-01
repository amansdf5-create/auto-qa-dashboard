// Fast RFC 4180 CSV parser (no dependencies). Handles quotes, escaped quotes, commas and
// newlines inside quotes, CRLF, a UTF-8 byte order mark, and tab or semicolon delimiters.
// Returns an array of rows, each an array of strings (same shape as sheet_to_json header:1).

function detectDelimiter(text) {
  const firstLine = text.slice(0, text.indexOf("\n") === -1 ? text.length : text.indexOf("\n"));
  const counts = { ",": 0, "\t": 0, ";": 0 };
  let inQ = false;
  for (const ch of firstLine) {
    if (ch === '"') inQ = !inQ;
    else if (!inQ && ch in counts) counts[ch]++;
  }
  return Object.entries(counts).sort((a, b) => b[1] - a[1])[0][1] > 0
    ? Object.entries(counts).sort((a, b) => b[1] - a[1])[0][0]
    : ",";
}

function parseCsv(input, { maxRows = Infinity } = {}) {
  let text = typeof input === "string" ? input : Buffer.from(input).toString("utf-8");
  if (text.charCodeAt(0) === 0xfeff) text = text.slice(1);
  const delim = detectDelimiter(text);
  const rows = [];
  let row = [];
  let field = "";
  let i = 0;
  const n = text.length;
  let inQuotes = false;

  while (i < n) {
    const ch = text[i];
    if (inQuotes) {
      if (ch === '"') {
        if (text[i + 1] === '"') { field += '"'; i += 2; continue; }
        inQuotes = false; i++; continue;
      }
      // copy a run of plain characters at once (much faster than char by char)
      const next = text.indexOf('"', i);
      const end = next === -1 ? n : next;
      field += text.slice(i, end);
      i = end;
      continue;
    }
    if (ch === '"' && field === "") { inQuotes = true; i++; continue; }
    if (ch === delim) { row.push(field); field = ""; i++; continue; }
    if (ch === "\n" || ch === "\r") {
      row.push(field); field = "";
      rows.push(row); row = [];
      if (rows.length >= maxRows) return rows;
      if (ch === "\r" && text[i + 1] === "\n") i++;
      i++;
      continue;
    }
    // plain run until the next special character
    let j = i + 1;
    while (j < n) {
      const c = text[j];
      if (c === delim || c === "\n" || c === "\r" || c === '"') break;
      j++;
    }
    field += text.slice(i, j);
    i = j;
  }
  if (field !== "" || row.length) { row.push(field); rows.push(row); }
  // drop trailing empty lines
  while (rows.length && rows[rows.length - 1].every(v => v === "")) rows.pop();
  return rows;
}

module.exports = { parseCsv, detectDelimiter };
