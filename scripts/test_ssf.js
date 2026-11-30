const XLSX = require('xlsx');
const path = require('path');

const filePath = path.join(__dirname, '..', 'downloads', 'Presales.xlsx');
const wb = XLSX.readFile(filePath);
const sheet = wb.Sheets['Presales - Male (1)'];
const rows = XLSX.utils.sheet_to_json(sheet, { header: 1, defval: '' });

console.log('Testing SSF format vs custom date calculation:');
const testSerials = [46350, 46351, 46352, 46353, 46354, 46356];
for (const s of testSerials) {
  const ssf = XLSX.SSF.format("yyyy-mm-dd", s);
  const utc = new Date((s - 25569) * 86400 * 1000).toISOString().split('T')[0];
  console.log(`Serial ${s}: SSF="${ssf}" | UTC="${utc}"`);
}

console.log('\nChecking all rows in Presales - Male (1) for call ID and date:');
for (let r = 2; r < rows.length; r++) {
  const row = rows[r];
  const dateVal = row[0];
  const callId = row[2];
  if (r > 135 && r < 165) {
    console.log(`Row ${r}: dateVal=${JSON.stringify(dateVal)} (type ${typeof dateVal}), callId=${JSON.stringify(callId)}`);
  }
}
