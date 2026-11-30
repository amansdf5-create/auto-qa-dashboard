const fs = require('fs');
const path = require('path');
const { execSync } = require('child_process');

const rootDir = path.resolve(__dirname, '..');
const outZip = path.resolve(rootDir, '..', 'auto-qa-dashboard.zip');

const psCmd = `powershell -Command "Get-ChildItem -Path '${rootDir}' -Exclude 'node_modules', 'downloads' | Compress-Archive -DestinationPath '${outZip}' -Force"`;
console.log('Running archive command...');
execSync(psCmd, { stdio: 'inherit' });

if (fs.existsSync(outZip)) {
  const stats = fs.statSync(outZip);
  console.log(`Successfully created: ${outZip} (${(stats.size / 1024 / 1024).toFixed(2)} MB)`);
}
