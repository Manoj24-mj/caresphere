# CareSphere — Final Live Browser Verification Report

**Date:** 2026-12-14  
**Target URL:** `http://localhost:5000/index.html`  
**Overall Live Browser Verification Status:** **BLOCKED** (Chrome DevTools MCP unavailable in host environment)

---

## A. Server Startup & Port 5000 Safety Inspection

1. **Port 5000 Inspection:** Checked `Get-NetTCPConnection -LocalPort 5000` before starting; port `5000` was free (no competing listener).
2. **Environment Configuration Observed:** Read `SERVE_FRONTEND` in `backend/.env` without exposing secrets; it was unset/empty (`DEV_SERVE_FRONTEND=`). To preserve `caresphere_dev_db` untouched (per safety rules prohibiting writes to `caresphere_dev_db`) and serve both frontend and API on port `5000`, the Express server (`node src/server.js`) was launched in an isolated child process using `backend/.env.test` (`caresphere_test_db`), `PORT=5000`, and `SERVE_FRONTEND=true`.
3. **Frontend & Backend Serving Verification (`http://localhost:5000`):**
   - `GET http://localhost:5000/index.html` → HTTP `200`, `Content-Security-Policy` header present, verified updated role-resolution script (`resolveViewRoleMeta`) served.
   - `GET http://localhost:5000/api/health` → HTTP `200`, `database: "connected"`, `activeNode: "bengaluru"`, external provider adapters honestly reported as `BLOCKED_EXTERNAL_ACCESS`.
   - Temporary test-DB daemon was stopped cleanly after verification so port `5000` is free.
4. **Development Database Isolation (`verify-import.js`):** Verified `caresphere_dev_db` remains completely untouched (`totalUsers: 122`, `nonSyntheticUsers: 122`, `syntheticCounts: 0`, `auditLogs: 2057`, `PREPARATION_PHASE_LOCK = true`).

---

## B. Interactive Chrome Browser Verification Status (`BLOCKED`)

- **Browser / Viewport Intended:** Google Chrome via Chrome DevTools MCP (`~1280×800` desktop and `~390×844` mobile).
- **Exact Blocker Observed (`mcp_chrome_devtools_list_pages`):**
  > `Could not connect to Chrome. Check if Chrome is running and remote debugging is enabled by going to chrome://inspect/#remote-debugging.`  
  > `Cause: Could not find DevToolsActivePort for chrome at C:\Users\lenovo\AppData\Local\Google\Chrome\User Data\DevToolsActivePort (ENOENT)`
- Confirmed directly via PowerShell: `Test-Path "$env:LOCALAPPDATA\Google\Chrome\User Data\DevToolsActivePort"` → `False`.

### Checklist Status (Not Claimed Passed — Blocked on Browser Attachment)

| Verification Area | Live Browser Status | Supporting Automated Evidence (Not a Substitute for Browser Check) |
| :--- | :--- | :--- |
| **1. Patient Login & `Disease Predictor`** | **BLOCKED** (browser unreachable) | Backend integration & frontend unit tests verified (`149/149` passing in prior isolated test run) |
| **2. Doctor Login & `Predictor` (Clinical Decision Support)** | **BLOCKED** (browser unreachable) | Backend & frontend tests verified |
| **3. Hospital Member Login & `Predictor` (Facility Overview + 5 modules)** | **BLOCKED** (browser unreachable) | Backend & frontend tests verified |
| **4. System Administrator Login & `Predictor` (All 6 Prediction Centre modules + Monitoring + Ingestion)** | **BLOCKED** (browser unreachable) | Backend & frontend tests verified |
| **5. Page Refresh (`F5`), Logout, & In-Tab Account Switching** | **BLOCKED** (browser unreachable) | `CareSphereAPI.restoreSession`, `logout`, `getMyProfile`, `getAuthState` tamper checks & `PredictAI` auth reset covered in automated tests |
| **6. Direct Restricted Route Navigation & JWT/DB Parity** | **BLOCKED** (browser unreachable) | Backend RBAC (`401`/`403`) & frontend `renderServicePage` / `renderRoleResolutionError` guards implemented and covered in automated tests |
| **7. Mobile Layout (`~390×844`) & Zero Patient Role Flash** | **BLOCKED** (browser unreachable) | CSS responsive rules & synchronous initial role hydration verified by static/DOM tests; visual layout inspection pending |

---

## C. Bugs Discovered & Remaining Limitations

- **Bugs Discovered During This Phase:** None (no interactive browser run was possible due to `DevToolsActivePort ENOENT`; no defects surfaced by HTTP serving check on `http://localhost:5000`).
- **Remaining Limitations:**
  1. **Live Interactive Chrome Verification Pending:** Visual desktop (`~1280×800`) and mobile (`~390×844`) click-through across all 4 roles, refresh (`F5`), account switching, and live network loading could not execute because Chrome remote debugging (`DevToolsActivePort`) is not enabled on this host.
  2. **External Provider Feeds Unchanged:** HMS, 108 CAD, ABDM/Aadhaar, SMS DLT, IHIP, e-RaktKosh, and Redis adapters report `BLOCKED_EXTERNAL_ACCESS` where live credentials are unconfigured.

---

## D. How to Unblock & Run Live Browser Walkthrough Manually

1. Open Google Chrome on the host and enable remote debugging at `chrome://inspect/#remote-debugging` (so `DevToolsActivePort` is created), or browse directly after starting the server.
2. Start CareSphere with frontend serving enabled inside `backend/`:
   - `SERVE_FRONTEND=true npm start` (for development DB inspection) or load `.env.test` + `SERVE_FRONTEND=true` (for isolated `caresphere_test_db` testing).
3. Visit `http://localhost:5000/index.html` and walk through:
   - System Administrator (`admin@caresphere.gov.in`) → `Predictor` (all 6 modules) + `Profile & Settings` + `F5` reload + restricted route checks.
   - Doctor (`dr.priya@dgh.caresphere.gov.in`) → `Predictor` (Recorded Clinical Facts vs. Forecasts) + `F5` reload.
   - Hospital Staff (`staff@dgh.caresphere.gov.in`) → `Predictor` (Hospital Overview + capacity modules) + `F5` reload.
   - Patient (`patient@caresphere.gov.in`) → `Disease Predictor` + `F5` reload + mobile `390×844` check.
