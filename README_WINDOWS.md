# AR Mobile Shop — Windows Desktop Build & Installation Guide

## Important Notes on the Environment
1. **Original GitHub Repository (`pipo-phones-management`)**: Returning HTTP 404 (private or unavailable without authentication). This application was built fresh implementing all requested AR Mobile Shop POS, inventory, IMEI, spare parts, repair, warranty, debt, cash register, expense, barcode, multi-language (EN/FR/AR RTL), and reporting modules. If you upload your existing project as a ZIP or temporarily make the repository public, its exact original colors/CSS can be applied on top.
2. **Windows `.EXE` Installer**: Because this workspace runs on Linux, a signed Windows `.exe` binary cannot be compiled directly here. All Electron desktop files (`electron/main.cjs`, `electron/preload.cjs`, `electron-builder.json`) and a ready-to-run GitHub Actions workflow (`.github/workflows/build-windows.yml`) are included.

## Persistent Data Location on Windows
All shop data lives safely outside the installation folder:
`%APPDATA%\AR Mobile Shop\`
- `ar_mobile_shop.sqlite` (WAL mode, versioned schema migrations)
- `uploads\` (logos, product photos, repair photos, expense receipts)
- `backups\` (atomic online backups created via SQLite `VACUUM INTO`)

Uninstalling or upgrading the application **never** deletes or overwrites this folder (`deleteAppDataOnUninstall: false`).

## Building the Windows `.EXE` Installer Locally (on Windows)
1. Install **Node.js 22 LTS**.
2. Open PowerShell inside the project folder and run:
   ```powershell
   npm install
   npm install -D electron@36 electron-builder@26
   npm run build
   npm run build:server
   npx electron-builder --win --config electron-builder.json
   ```
3. Your standalone installer will be created at:
   `release/AR-Mobile-Shop-Setup-0.0.0.exe`

*(Optionally add a converted `build/icon.ico` file before building to embed your custom icon in the EXE and shortcuts.)*

## Building Automatically with GitHub Actions
Push this repository to GitHub, open the **Actions** tab, select **Build Windows Installer (.EXE)**, and click **Run workflow**. Download the finished `.exe` from the workflow Artifacts.

## First Launch
- The fresh database contains **zero** sample customers, sales, products, repairs, or debts.
- On first open, you will be prompted to create your **Administrator** account and configure your store name and language (English / French / Arabic RTL).
- From **Settings → Backup & Restore**, create manual backups anytime, restore safely (with automatic integrity check and pre-restore safety backup), or perform a protected shop data reset by typing `RESET`.
