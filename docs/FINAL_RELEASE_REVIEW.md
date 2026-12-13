# CareSphere Final Release Review & Git Hygiene Checklist

**Current Branch:** `main`
**HEAD Commit:** `a77a428` (`docs(readiness): add P0-P3 readiness runbooks, Break-Glass workflow, manual QA checklist, and engineering report`)
**Release State:** **HOLD FOR HUMAN REVIEW, PHASE 4 IMPORT AUTHORIZATION & MANUAL BROWSER QA** (Do NOT commit, push, or deploy automatically)

---

## 1. Security & Hygiene Audit of Working Tree

- **`.env` / Secrets Check:** Verified zero `.env` files, private keys, or patient PHI are staged or tracked in pending diffs. (`backend/.env` and `backend/storage/` remain gitignored; only `backend/.env.example` template was updated.)
- **Mock / Fake Data Check:** Verified zero fake provider data, fake tokens, or fake PII exist in modified source or documentation files.
- **Database Safety:** Zero destructive migrations or database resets executed; `backend/prisma/migrations/` unchanged (`3` existing migrations).
- **Orphaned Backup Folder (`CareSphere-phase16/`):**
  - Untracked snapshot dated `2026-12-06` containing a duplicate tree (`CareSphere-phase16/` + `CareSphere-phase16/CareSphere-final/`), zero `.git` metadata, and zero unique source code compared to `main`.
  - Contains a local `CareSphere-phase16/backend/.env` copy outside Git.
  - **Risk & Recommendation:** **DO NOT** run `git add .` or `git add -A` while `CareSphere-phase16/` sits in the workspace root! Inspect `CareSphere-phase16/backend/.env` locally if needed, then delete `CareSphere-phase16/` outside Git (`Remove-Item`) before staging release commits.

---

## 2. File-by-File Inventory (Tracked & New Files)

> *Note: Final exact file list and diff status will be refreshed after Part 6 & Part 7 edits complete.*

- **Security & Config:** `backend/src/app.js` (dynamic SHA-256 CSP inline script hashing across served HTML files), `backend/src/config/database.js` (reject `sslmode=disable` in prod), `backend/.env.example` (`REDIS_TLS_REQUIRED=true`).
- **Frontend:** `index.html`, `assets/caresphere-api.js`, `assets/caresphere-guide.js`, `assets/caresphere-guide.css` (delegated report preview handler, ambulance `.catch` normalization, guide floating toast CSS extraction, dedicated Break-Glass Clinician/Responder & Admin Review UI).
- **Tests:** `backend/tests/api.test.js`, `backend/tests/integrations.test.js`, `backend/tests/otp-auth.test.js`, `backend/tests/performance.test.js`, `backend/tests/emergency-access-safeguard.test.js`, `backend/tests/synthetic-import.test.js` (`63` backend tests total), and `assets/*.test.js` (`76` frontend tests total) = `139` passing tests.
- **Documentation:** `README.md`, `backend/README.md`, `docs/CARESPHERE_MASTER_COMPLETION_REPORT.md`, `docs/PHASE3_DEVELOPMENT_DB_IMPORT_RUNBOOK.md`, `docs/PRODUCTION_READINESS_AND_INTEGRATIONS.md`, `docs/PRODUCTION_INFRASTRUCTURE_READINESS.md`, `docs/EXTERNAL_PROVIDER_INTEGRATION_READINESS.md`, `docs/MANUAL_BROWSER_TEST_CHECKLIST.md`, `docs/PRISMA_SECURITY_ADVISORY_REMEDIATION.md`, `docs/BREAK_GLASS_WORKFLOW.md`, `docs/FINAL_RELEASE_REVIEW.md`, `docs/CARESPHERE_FINAL_ENGINEERING_AND_READINESS_REPORT.md`.

---

## 3. Recommended Manual Staging & Commit Structure (After Approval)

Never run `git add -A`. Stage explicitly by logical group after deleting or moving `CareSphere-phase16/` safely:

1. **Commit 1 — Security, CSP & Config Hardening:**
   `git add backend/src/app.js backend/src/config/database.js backend/.env.example backend/tests/api.test.js`
   Message: `fix(security): enforce SHA-256 CSP hashes, strict style-src, and prod TLS database check`
2. **Commit 2 — Frontend Error Normalization, Style Hardening & Break-Glass UI:**
   `git add index.html onboarding.html assets/`
   Message: `feat(ui,security): eliminate inline style CSP dependencies and add clinician/admin break-glass UI`
3. **Commit 3 — Production Readiness, Integration, Prisma & QA Documentation:**
   `git add README.md backend/README.md docs/`
   Message: `docs(readiness): update test totals, infrastructure/provider runbooks, and release checklist`

---

## 4. Pre-Commit Release Gate

- [x] `git diff --check` clean (re-verified at final step)
- [x] `npm run test:all` passing (re-verified after all edits)
- [x] Prisma validate / migrate status / generate passing
- [ ] `CareSphere-phase16/` safely inspected & removed outside Git by repository owner
- [ ] Live manual browser walkthrough completed (`docs/MANUAL_BROWSER_TEST_CHECKLIST.md`)
- [ ] Repository owner explicit authorization to commit & push to `origin/main`
