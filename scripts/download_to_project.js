const fs = require('fs');
const path = require('path');

const targetDir = 'C:\\Users\\Admin\\.gemini\\antigravity\\scratch\\crm-audit-dashboard\\downloads';
if (!fs.existsSync(targetDir)) fs.mkdirSync(targetDir, { recursive: true });

const sheets = [
  { id: '17pUelHxCzOBArAhB9WcOkqJPLXy-Z8ouzHYdcDxMyp4', name: 'O5' },
  { id: '1tk_9ZS76bcVLxjEhOPbDxdP1pydDL-GhAYG2WG2Y9Ws', name: 'PC_Male' },
  { id: '13tlfM9yh4ICnHNEcz3ZBwsxU7rOrVloQdpsq_GlaFIU', name: 'PC_Female' }
];

async function run() {
  for (const s of sheets) {
    const url = `https://docs.google.com/spreadsheets/d/${s.id}/export?format=xlsx`;
    const dest = path.join(targetDir, `${s.name}.xlsx`);
    console.log(`Downloading ${s.name} to ${dest}...`);
    try {
      const res = await fetch(url, {
        headers: { 'User-Agent': 'Mozilla/5.0' },
        redirect: 'follow'
      });
      if (res.ok) {
        const buf = Buffer.from(await res.arrayBuffer());
        fs.writeFileSync(dest, buf);
        console.log(`Saved ${s.name}.xlsx (${buf.length} bytes)`);
      } else {
        console.error(`Failed ${s.name}: HTTP ${res.status}`);
      }
    } catch (e) {
      console.error(`Error downloading ${s.name}:`, e.message);
    }
  }
}

run();
