const XLSX = require('xlsx');
const path = require('path');
const fs = require('fs');

const downloadsDir = path.join(__dirname, '..', 'downloads');
const sheetsToFetch = [
  { id: '17pUelHxCzOBArAhB9WcOkqJPLXy-Z8ouzHYdcDxMyp4', name: 'O5' },
  { id: '1tk_9ZS76bcVLxjEhOPbDxdP1pydDL-GhAYG2WG2Y9Ws', name: 'PC_Male' },
  { id: '13tlfM9yh4ICnHNEcz3ZBwsxU7rOrVloQdpsq_GlaFIU', name: 'PC_Female' },
  { id: '1SV_YMG6wYsp8IvZ66rTjJMtcsbjEYHg4r2L83LAq7aQ', name: 'CRM_audit_O1_to_O4' }
];

async function checkAndSync() {
  console.log('====================================================');
  console.log(`FETCHING LATEST LIVE DATA FROM GOOGLE SHEETS`);
  console.log(`Current Time: ${new Date().toISOString()}`);
  console.log('====================================================\n');

  for (const s of sheetsToFetch) {
    const url = `https://docs.google.com/spreadsheets/d/${s.id}/export?format=xlsx`;
    const dest = path.join(downloadsDir, `${s.name}.xlsx`);
    const oldSize = fs.existsSync(dest) ? fs.statSync(dest).size : 0;
    
    console.log(`Downloading latest "${s.name}" from Google Sheets...`);
    try {
      const res = await fetch(url, {
        headers: { 'User-Agent': 'Mozilla/5.0' },
        redirect: 'follow'
      });
      console.log(`  HTTP status: ${res.status} ${res.statusText}`);
      if (res.ok) {
        const buf = Buffer.from(await res.arrayBuffer());
        fs.writeFileSync(dest, buf);
        console.log(`  Updated ${s.name}.xlsx (Previous: ${oldSize} bytes -> Now: ${buf.length} bytes)`);
      } else {
        console.log(`  Could not download ${s.name} directly (HTTP ${res.status})`);
      }
    } catch (e) {
      console.error(`  Error downloading ${s.name}:`, e.message);
    }
  }

  console.log('\n====================================================');
  console.log(`INSPECTING LATEST DATES IN DOWNLOADED SHEETS`);
  console.log('====================================================\n');

  const filesToCheck = [
    { file: 'O5.xlsx', tabs: ['O5+ Male', 'O5+ Female'] },
    { file: 'PC_Male.xlsx', tabs: ['PC Male - Entire Parameter wise'] },
    { file: 'PC_Female.xlsx', tabs: ['Pc Female Accuracy'] },
    { file: 'CRM_audit_O1_to_O4.xlsx', tabs: ['Month 1 - Male', 'Month 2 - Male ', 'Month 3 - Male ', 'Month 4 - Male'] },
    { file: 'crm_audit_o1_to_o4.xlsx', tabs: ['Month 1 - Male', 'Month 2 - Male ', 'Month 3 - Male ', 'Month 4 - Male'] }
  ];

  for (const item of filesToCheck) {
    const filePath = path.join(downloadsDir, item.file);
    if (!fs.existsSync(filePath)) continue;

    try {
      const wb = XLSX.readFile(filePath, { cellDates: true });
      for (const t of item.tabs) {
        const ws = wb.Sheets[t];
        if (!ws) continue;
        const rows = XLSX.utils.sheet_to_json(ws, { header: 1 });
        if (rows.length < 3) continue;

        // Find date column in row 0 / row 1
        let dateCol = -1;
        const r0 = rows[0] || [];
        for (let c = 0; c < 10; c++) {
          if (/date/i.test(String(r0[c] || ''))) {
            dateCol = c;
            break;
          }
        }
        if (dateCol === -1) dateCol = 0; // fallback col 0

        const allDates = [];
        for (let r = 2; r < rows.length; r++) {
          const val = rows[r] ? rows[r][dateCol] : null;
          if (!val) continue;
          let str = '';
          if (val instanceof Date) {
            str = val.toISOString().substring(0, 10);
          } else if (typeof val === 'number' && val > 40000 && val < 60000) {
            const d = new Date((val - 25569) * 86400 * 1000);
            str = d.toISOString().substring(0, 10);
          } else {
            str = String(val).trim();
          }
          if (str) allDates.push(str);
        }

        const uniqueDates = Array.from(new Set(allDates)).sort();
        const recentDates = uniqueDates.slice(-8);

        // Check specifically for Saturday (Nov 28), Sunday (Nov 29), Monday (Nov 30)
        const hasNov28 = allDates.some(d => d.includes('2026-11-28') || d.includes('28/11') || d.includes('28-11'));
        const hasNov29 = allDates.some(d => d.includes('2026-11-29') || d.includes('29/11') || d.includes('29-11'));
        const hasNov30 = allDates.some(d => d.includes('2026-11-30') || d.includes('30/11') || d.includes('30-11'));

        console.log(`[${item.file} -> "${t}"]`);
        console.log(`  Total Rows: ${rows.length - 2} | Unique Dates: ${uniqueDates.length}`);
        console.log(`  Latest Dates in Sheet: ${recentDates.join(', ')}`);
        console.log(`  Saturday Nov 28 present? ${hasNov28 ? 'YES' : 'NO'}`);
        console.log(`  Sunday Nov 29 present?   ${hasNov29 ? 'YES' : 'NO'}`);
        console.log(`  Monday Nov 30 present?   ${hasNov30 ? 'YES' : 'NO'}\n`);
      }
    } catch (e) {
      console.error(`Error reading ${item.file}:`, e.message);
    }
  }
}

checkAndSync();
