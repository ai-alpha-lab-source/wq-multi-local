# AI Agent Handoff & Local Setup Guide (`wq-multi-local`)

Use these exact instructions when setting up and running the **WorldQuant Brain Multi-Account Local Agent (Classic Mode)** on another laptop.

## 1. Prerequisites
- **Node.js** `>= 18.0.0` (uses native `fetch`; tested on Node `v25.8.0`).

## 2. Extract the ZIP & Navigate
1. Extract `wq-multi-local.zip` into a local folder (e.g., `wq-multi-local/`).
2. Open a terminal inside that extracted folder:
```bash
cd wq-multi-local
```

## 3. Install Dependencies
```bash
npm install
```
*(Only `express` is required; there is no `.env` file needed and zero hardcoded credentials.)*

## 4. Verify Syntax & Startup
Run a quick syntax check:
```bash
node --check src/server.js
node --check src/multi-account-manager.js
node --check src/account-runner.js
node --check src/wq-client.js
```

## 5. Start the Local Server
Start the server in the background (or via `start.bat` on Windows):
```bash
npm start
```
- The server binds to `http://127.0.0.1:3000` (override port with `PORT=3001 npm start` if `3000` is busy).
- Verify it is healthy:
  ```bash
  curl http://localhost:3000/health
  ```
  Expected JSON: `{"status":"ok","globalStatus":"STOPPED","totalAccounts":0,"activeSlotsCount":0}`

## 6. User Onboarding (In Browser at `http://localhost:3000`)
1. Click **+ Add Account** to add up to **10** WorldQuant Brain accounts (label, email, password, 1–3 concurrent slots).
2. Credentials and per-account deduplication registries are saved locally in `wq-multi-local/data/` (gitignored).
3. Click **Test Login** or **Sync All** to import existing simulated alphas from WorldQuant Brain into each account's `DedupRegistry`.
4. Adjust Classic settings (`Region`, `Universe`, `Delay`, `Decay`, `Neutralization`, `Lookback Days`, `Matrix Operators`) under **Classic Settings & Alerts**.
5. Click **▶ Start All** to run simultaneous Classic time-series alpha simulations across all enabled accounts.

