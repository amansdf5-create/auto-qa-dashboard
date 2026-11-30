const { execSync } = require("child_process");

const GIT = 'C:\\Users\\Admin\\git\\cmd\\git.exe';
const repoUrlWithToken = 'https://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@github.com/amansdf5-create/auto-qa-dashboard.git';
const cleanRepoUrl = 'https://github.com/amansdf5-create/auto-qa-dashboard.git';

try {
  console.log("Setting remote origin with token...");
  execSync(`"${GIT}" remote set-url origin "${repoUrlWithToken}"`, { stdio: "inherit" });

  console.log("Adding changes to git...");
  execSync(`"${GIT}" add .`, { stdio: "inherit" });

  console.log("Committing changes...");
  try {
    execSync(`"${GIT}" commit -m "Optimize for Render free tier: instant port bind, 0.70MB compact gzip cache, sequential memory-safe workbook parser"`, { stdio: "inherit" });
  } catch (commitErr) {
    console.log("Commit notice:", commitErr.message);
  }

  console.log("Pushing to main branch...");
  execSync(`"${GIT}" push origin main`, { stdio: "inherit" });
  console.log("Push completed successfully!");
} finally {
  console.log("Scrubbing token from remote origin...");
  execSync(`"${GIT}" remote set-url origin "${cleanRepoUrl}"`, { stdio: "inherit" });
  console.log("Remote origin sanitized.");
}
