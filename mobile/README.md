# Traya Auto QA Android app

An Android app with every dashboard feature in app screens (`/m`):

| Tab | What it does |
|---|---|
| Overview | Agreement, recall and specificity per segment and month against the targets, monthly or weekly trend, parameters furthest below target |
| Accuracy | Parameters (search, sort by lowest recall or specificity, full counts), Auditors (agreement per auditor, their calls), Pipeline (Chronic, Regressing, Intermittent and other statuses, monthly rates, recommended action) |
| Calls | Search by call ID or auditor, filter mismatches or transcript errors, Auto QA vs manual per parameter, mark transcript errors (admin) |
| Tools | Parameter Summary (upload an export, filter by segment, agent and dates, export CSV), Daily Fail Review (preview, view each email, send per segment or all, QA mapping, email format, send log), Vertical report (preview, send now, To / CC / BCC, 8 PM schedule) |
| More | Sync status and Sync now (admin), Gmail connection (admin), log out |

Viewers see the reading screens and Parameter Summary; email and settings screens are for admins, as on the dashboard.

It is installed from an `.apk` file, not from the Play Store.

## Get the .apk file

1. On GitHub open **Actions > Android app (APK) > Run workflow**. Optional: change the version (for example 1.0.1).
2. When the run finishes (about 5 minutes), open it and download the file under **Artifacts**. It is a zip that contains `TrayaAutoQA-<version>.apk`.
3. For a direct download link, push a tag instead: `git tag app-v1.0.1 && git push origin app-v1.0.1`. The `.apk` appears on the repository's **Releases** page.

## Install on a phone

1. Send the `.apk` to the phone (WhatsApp, email, Google Drive) and tap it.
2. Android asks to allow installing from that app (Chrome, Files, WhatsApp): tap **Settings > Allow from this source**, go back, tap **Install**.
3. Open **Traya Auto QA** and sign in with the dashboard password.

Android 8.0 or newer. No iPhone version: iPhones cannot install apps from a file.

## One-time setup: signing key (do this before sharing the app)

Every version must be signed with the same key, or phones refuse the update. Create the key once, on any computer with Java:

```
keytool -genkeypair -v -keystore traya-autoqa.jks -alias traya-autoqa -keyalg RSA -keysize 2048 -validity 10000
```

Then in GitHub **Settings > Secrets and variables > Actions** add:

| Secret | Value |
|---|---|
| `ANDROID_KEYSTORE_BASE64` | output of `base64 -w0 traya-autoqa.jks` (macOS: `base64 -i traya-autoqa.jks`) |
| `ANDROID_KEYSTORE_PASSWORD` | the keystore password you chose |
| `ANDROID_KEY_ALIAS` | `traya-autoqa` |
| `ANDROID_KEY_PASSWORD` | the key password you chose |

Keep `traya-autoqa.jks` and its passwords somewhere safe. Without them no update can be installed over the existing app.

## What the app does

- Shows only the dashboard's own address; other links (Google Sheets, Google sign-in for Connect Gmail) open in the phone's browser. Google blocks its sign-in inside apps, so connect Gmail from a computer or the phone's browser.
- Keeps the login (the server's secure, HttpOnly session cookie). Log out from More.
- "Choose file" opens the phone's file picker for Parameter Summary uploads.
- CSV exports are saved to the phone's Downloads folder.
- HTTPS only; screen shows "Can't reach the dashboard" with a Try again button when offline or while the server wakes up.

## Changing the address

Run the workflow with a different "Dashboard address", or build locally: `./gradlew assembleRelease -PdashboardUrl=https://your-host`.
