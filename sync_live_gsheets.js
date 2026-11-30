const { execSync } = require("child_process");
const fs = require("fs");
const path = require("path");
const XLSX = require("xlsx");

const SPREADSHEET_ID = "1SV_YMG6wYsp8IvZ66rTjJMtcsbjEYHg4r2L83LAq7aQ";
const SYNC_DIR = path.join(__dirname, "server", "live_sheets");
const UNIFIED_XLSX = path.join(__dirname, "server", "live_sheet.xlsx");

if (!fs.existsSync(SYNC_DIR)) {
  fs.mkdirSync(SYNC_DIR, { recursive: true });
}

async function syncAllSheets() {
  console.log("Listing sheets via gsheets CLI...");
  const listRaw = execSync(`gsheets.cmd readonly list-sheets ${SPREADSHEET_ID} --json`, { encoding: "utf-8" });
  const sheets = JSON.parse(listRaw);
  console.log(`Found ${sheets.length} sheets in Google Spreadsheet.`);

  const targetTabs = [
    "Month 1 - Male",
    "Month 1 - Female Updated",
    "Month 2 - Male ",
    "Month 2 - Female updated",
    "Month 3 - Male ",
    "Month 3 - Female Updated",
    "Month 4 - Male",
    "Month 4 - Female Updated",
    "New - Month 1"
  ];

  const wb = XLSX.utils.book_new();

  for (const tabName of targetTabs) {
    const safeName = tabName.replace(/[^a-zA-Z0-9_-]/g, "_");
    const csvPath = path.join(SYNC_DIR, `${safeName}.csv`);
    console.log(`Exporting "${tabName}" to CSV...`);
    
    try {
      execSync(`gsheets.cmd readonly export ${SPREADSHEET_ID} "${csvPath}" --format csv --sheet "${tabName}"`, {
        encoding: "utf-8",
        stdio: "pipe"
      });

      const csvContent = fs.readFileSync(csvPath, "utf-8");
      const ws = XLSX.read(csvContent, { type: "string" }).Sheets.Sheet1;
      XLSX.utils.book_append_sheet(wb, ws, tabName.trim());
      console.log(`  Added "${tabName}" to unified workbook.`);
    } catch (e) {
      console.error(`  Error exporting "${tabName}":`, e.message);
    }
  }

  XLSX.writeFile(wb, UNIFIED_XLSX);
  console.log(`Successfully generated unified workbook: ${UNIFIED_XLSX}`);
}

syncAllSheets().catch(console.error);
