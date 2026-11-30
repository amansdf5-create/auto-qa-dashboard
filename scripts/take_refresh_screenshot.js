const { chromium } = require("playwright");
const path = require("path");

(async () => {
  const browser = await chromium.launch({ headless: true });
  const context = await browser.newContext({ viewport: { width: 1440, height: 900 } });
  const page = await context.newPage();

  console.log("Navigating to http://localhost:5000...");
  await page.goto("http://localhost:5000", { waitUntil: "networkidle" });
  await page.waitForTimeout(2000);

  const screenshotPath = path.join("C:/Users/Admin/.gemini/antigravity/brain/b54d66fe-254a-44f8-ba8f-1d45d7d5996b", "dashboard_live_refresh_button.png");
  await page.screenshot({ path: screenshotPath });
  console.log("Screenshot saved to:", screenshotPath);

  await browser.close();
})();
