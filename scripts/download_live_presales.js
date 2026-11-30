const { execSync } = require('child_process');
const path = require('path');
const fs = require('fs');

const sheetId = '1Djk5-jEOI95zB6sZdgMZZB4-69YYEktcHqeRzWfuJ0A';
const destPath = path.join(__dirname, '..', 'downloads', 'Presales_live.xlsx');

console.log('Downloading live Presales sheet...');
try {
  execSync(`gsheets readonly export ${sheetId} "${destPath}" --format xlsx`, { shell: 'powershell.exe', stdio: 'inherit' });
  console.log('Downloaded successfully:', fs.statSync(destPath).size, 'bytes');
} catch (e) {
  console.error('Download error:', e.message);
}
