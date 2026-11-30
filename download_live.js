const https = require('https');
const fs = require('fs');

const url = 'https://docs.google.com/spreadsheets/d/1SV_YMG6wYsp8IvZ66rTjJMtcsbjEYHg4r2L83LAq7aQ/export?format=xlsx';
const dest = 'C:/Users/Admin/.gemini/antigravity/scratch/crm-audit-dashboard/live_sheet.xlsx';

function download(url, dest, cb) {
  https.get(url, (res) => {
    if (res.statusCode === 302 || res.statusCode === 307 || res.statusCode === 301) {
      console.log('Redirecting to:', res.headers.location);
      return download(res.headers.location, dest, cb);
    }
    if (res.statusCode !== 200) {
      console.error('Failed with status:', res.statusCode);
      return;
    }
    const file = fs.createWriteStream(dest);
    res.pipe(file);
    file.on('finish', () => {
      file.close(cb);
    });
  }).on('error', (err) => {
    console.error('Download error:', err.message);
  });
}

download(url, dest, () => {
  console.log('Downloaded live_sheet.xlsx! File size:', fs.statSync(dest).size);
});
