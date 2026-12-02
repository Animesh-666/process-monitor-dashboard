# Process Monitoring and Management Dashboard

**Course:** Operating Systems (`PCC-CS502` / `PCC-CS592`, MAKAUT 5th Semester)  
**Group 4 (`3D+IT`):**
* Supratim Maiti (`27600125162`) — Dashboard UI
* Bapinmoy Ghosh (`27600125163`) — Live Charts, Anomaly Badges & Stress Script
* Rochit Mukherjee (`27600125164`) — Project Report
* Animesh Mondal (`27600125165`) — Backend API, OS Telemetry Hooks, Auth & Safe Kill Logic
* Ritika Samanta (`27600125166`) — Presentation Slides, Viva Q&A & End-to-End Testing

---

## Problem Statement

A laboratory computer becomes slow because several applications consume excessive resources or stop responding. This utility monitors all running OS processes in real time, displays their PIDs, PPIDs, CPU %, and memory usage, highlights resource-hog anomalies, and allows an authenticated administrator (`labadmin`) to safely terminate selected processes with an audit trail.

---

## Project Structure

```text
process-monitor-dashboard/
  package.json
  telemetry_test.js          # Stage 1 standalone OS telemetry verifier
  server.js                  # Express backend, auth, protected guardrail, hybrid storage
  stress_test.js             # Controlled dummy CPU/RAM hog (standalone or forked child)
  local_store.json           # Auto-created local JSON fallback (audit_logs, alert_events, settings)
  serviceAccountKey.json     # Optional Firebase Admin SDK key (git-ignored)
  .gitignore
  README.md
  public/
    index.html               # 100% offline dark-mode dashboard UI
    style.css                # Pure CSS3 operations console styling
    app.js                   # Polling, <canvas> chart, PCB inspector, modals, CSV export
```

---

## Quick Start (Windows / Linux / macOS)

### Prerequisites
* **Node.js v18+ LTS** (tested on Node `v24.16.0` on Windows 11).

### 1. Install Dependencies (if `node_modules/` is not already present)
```powershell
cd process-monitor-dashboard
npm install
npm install --save-optional firebase-admin
```

### 2. Verify OS Telemetry (Optional Stage 1 Check)
```powershell
npm run telemetry
```

### 3. Start the Dashboard Server
```powershell
npm start
```
Open **http://localhost:3000** in Chrome or Edge.

### Environment Variables (Optional)
* `PORT`: Server port (default `3000`).
* `ADMIN_PASSWORD`: Password for `labadmin` (defaults to `labadmin123` with a startup console warning when unset).
* `FIREBASE_KEY_PATH`: Custom path to `serviceAccountKey.json` (defaults to `./serviceAccountKey.json`).

Example in PowerShell:
```powershell
$env:PORT = "3000"
$env:ADMIN_PASSWORD = "YourLabPassword"
npm start
```

---

## Lab Portability & Pendrive Demo Notes

1. **Offline Pendrive Portability:**
   * Copy the **entire `process-monitor-dashboard` folder including `node_modules/`** onto your USB pendrive.
   * Because `public/` uses zero CDNs/external fonts and `server.js` automatically falls back to `local_store.json`, the full dashboard runs **100% offline** in a college lab without `npm install` or internet access.
2. **Terminating Elevated / System-Owned Processes:**
   * Standard user terminals cannot terminate Administrator-owned applications (OS returns `EPERM` / `Access is denied` $\rightarrow$ HTTP `403`).
   * To manage elevated apps during evaluation, open **Command Prompt / PowerShell as Administrator** on Windows (or run with `sudo` on Linux/macOS) before running `npm start`.
3. **Safe Live Demo (No Risk to Lab Apps):**
   * Log in as `labadmin` and click **`+ Spawn Test Hog`** in the top bar (or run `npm run hog` in another terminal).
   * The forked `stress_test.js` child process displays `PPID = serverPid` and a red **`TEST HOG`** badge, demonstrating parent-child creation (`fork`), PCB inspection, resource monitoring, and clean termination.
4. **Windows Telemetry Note:**
   * `systeminformation` reports per-process `CPU %` as a percentage of total logical cores across two consecutive polls (`~2s` interval), and `PID 0` (`System Idle Process`) is filtered out to prevent false idle-CPU alerts.
   * On Windows 12-core CPUs, a single-core 65% loop shows ~5% total CPU and ~295 MB RSS; you can temporarily lower the CPU/RAM threshold sliders to trigger live anomaly alerts during the demo.

---

## Optional Firebase Firestore Setup

1. Create a Firestore database in the Firebase Console (**Build $\rightarrow$ Firestore Database**).
2. Open **Project Settings $\rightarrow$ Service accounts $\rightarrow$ Generate new private key**.
3. Save the downloaded file as `serviceAccountKey.json` inside `process-monitor-dashboard/`.
4. Restart `npm start`. The top-bar badge displays **`Cloud: Firestore`** when online and automatically switches to **`Storage: Local Fallback`** (`local_store.json`) within ~2.5s if Wi-Fi disconnects.

---

## Acceptance Test Checklist

1. **Offline Startup & UI:** `npm start` serves `http://localhost:3000` with zero console errors and zero internet requests.
2. **Live Telemetry Polling:** Process table displays `PID`, `PPID`, `Process Name`, `State`, `CPU %`, and `Memory (MB & %)`, refreshing every `2s` without overlapping fetches.
3. **Guest Read-Only Lock:** As Guest, Terminate buttons are disabled, Audit Log displays a login prompt (no `401` polling spam), and unauthenticated API calls to protected routes return `401`.
4. **Admin Authentication (`labadmin`):** Valid credentials log in and unlock controls; wrong passwords return `401` without breaking UI state.
5. **Test Hog Lifecycle:** Clicking **`+ Spawn Test Hog`** forks `stress_test.js` (`TEST HOG` badge, red row highlight); Graceful or Force Kill terminates it, dropping resource usage and logging a `"success"` audit entry.
6. **Protected Process Guardrail:** Direct/API termination attempts against `PID 4`, `explorer.exe`, or the dashboard's `serverPid` return HTTP `403` and log a `"blocked"` entry.
7. **Non-Existent PID Handling:** Terminating an unknown PID (e.g., `999999`) returns HTTP `404` JSON without crashing the server.
8. **Offline Fallback:** Disconnecting Wi-Fi switches the storage badge to **`Storage: Local Fallback`** within ~3s while audit logs and threshold updates continue via `local_store.json`.
9. **CSV Exports:** Both **Export CSV** (process snapshot) and **Export Audit CSV** (Admin audit trail) download valid RFC 4180 `.csv` files.
