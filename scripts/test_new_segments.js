const ds = require('../server/dataService');
const path = require('path');

const downloadsDir = 'C:\\Users\\Admin\\.gemini\\antigravity\\scratch\\crm-audit-dashboard\\downloads';

const newSegments = [
  {
    id: 'o5-male',
    name: 'O5 Male',
    sheetName: 'O5+ Male',
    filePath: path.join(downloadsDir, 'O5.xlsx'),
    category: 'Month 5',
    gender: 'Male'
  },
  {
    id: 'o5-female',
    name: 'O5 Female',
    sheetName: 'O5+ Female',
    filePath: path.join(downloadsDir, 'O5.xlsx'),
    category: 'Month 5',
    gender: 'Female'
  },
  {
    id: 'pc-male',
    name: 'PC Male',
    sheetName: 'PC Male - Entire Parameter wise',
    filePath: path.join(downloadsDir, 'PC_Male.xlsx'),
    category: 'PC Segment',
    gender: 'Male'
  },
  {
    id: 'pc-female',
    name: 'PC Female',
    sheetName: 'Pc Female Accuracy',
    filePath: path.join(downloadsDir, 'PC_Female.xlsx'),
    category: 'PC Segment',
    gender: 'Female'
  }
];

async function testParse() {
  for (const def of newSegments) {
    console.log(`\n======================================================`);
    console.log(`TEST PARSING: ${def.name} (${def.sheetName})`);
    console.log(`======================================================`);
    try {
      const parsed = ds.parseSheet(def.sheetName, def.filePath, def);
      if (!parsed) {
        console.log(`FAILED: parseSheet returned null for ${def.name}`);
        continue;
      }
      console.log(`Success!`);
      console.log(`  - Calls loaded: ${parsed.calls.length}`);
      console.log(`  - Parameters: ${parsed.parameters.length} (${parsed.parameters.slice(0, 5).map(p => p.name).join(", ")}...)`);
      console.log(`  - Auditors (${parsed.auditors.length}): ${parsed.auditors.slice(0, 5).join(", ")}`);
      console.log(`  - Sample call: ID=${parsed.calls[0]?.id}, Date=${parsed.calls[0]?.date}, Auditor=${parsed.calls[0]?.auditor}`);
    } catch (e) {
      console.error(`ERROR parsing ${def.name}:`, e);
    }
  }
}

testParse();
