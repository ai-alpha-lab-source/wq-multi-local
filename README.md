# WorldQuant Brain Multi-Account Local Agent (v2.0)

A clean, **100% local**, **zero-hardcoded-credentials** multi-account alpha simulation dashboard powered by the **Classic Time-Series & Vector Engine**.

## Features
- **Up to 10 Accounts Simultaneously:** Add, edit, enable/disable, test login, and run up to **10 WorldQuant Brain accounts** in parallel (up to 3 concurrent simulation slots per account = **30 simultaneous simulations**).
- **Zero Hardcoded Credentials:** All account emails, passwords, and optional notification tokens are entered via the dashboard UI and stored locally inside `data/` (gitignored).
- **Classic Alpha Concept Only:** Pure single-variable time-series (`ts_rank`, `ts_zscore`, `ts_delta`, `ts_mean`, `ts_decay_linear`, `ts_av_diff`, `ts_backfill`) and vector (`vec_avg`, `vec_sum`, `vec_choose_first`) sweeps across configurable lookback days.
- **Per-Account Deduplication & Staggered Cursors:** Each account maintains its own `DedupRegistry` and exploration cursor (`data/accounts/<id>/`) and automatically staggers its starting data category so accounts don't duplicate work.
- **Full Main Features:**
  - Global `Start All` / `Pause All` / `Resume All` / `Stop All` / `Sync All` + per-account controls
  - Real-time SSE live slots, progress bars, and color-coded logs
  - Simulation History & Passed/Promising (`Sharpe > 1.0`) filtering + search
  - Brain Data Explorer (Categories → Datasets → Fields) + Manual Queue
  - Schedule & Target Auto-Stop, JSON Backup/Restore, Markdown Report export
  - Optional Mobile Push Alerts (ntfy.sh, Telegram, Discord)

## Quick Start (Local)
1. Double-click `start.bat` (or run `npm install && npm start` inside `wq-multi-local`).
2. Open `http://localhost:3000`.
3. Click **+ Add Account** to add up to 10 WorldQuant Brain accounts.
4. Click **▶ Start All** to run simultaneous Classic alpha simulations across all enabled accounts.

