# CareSphere Prisma Security Advisory Investigation & Remediation Plan

**Current Locked Versions (`backend/package-lock.json`):**
- `@prisma/client`: `6.19.3` (declared `"^6.4.1"` in `dependencies`)
- `prisma`: `6.19.3` (declared `"^6.4.1"` in `devDependencies`)
- `@prisma/config`: `6.19.3` → `deepmerge-ts@8.0.2`, `effect@3.22.6` (via npm overrides)

**Verdict:** **RESOLVED via npm overrides** — `deepmerge-ts@8.0.2` and `effect@3.22.6` forced through `@prisma/config@6.19.3` → `prisma@6.19.3`. `prisma` and `@prisma/client` remain at 6.19.3. All 118 backend tests pass. `npm audit` reports 0 vulnerabilities.

**No breaking major version upgrade required.** The overrides approach was validated in an isolated copy (all 118 tests passed, 0 vulnerabilities) before applying to the real `backend/package.json`.

---

## 1. Verified Dependency Tree & Advisories (`npm audit` in `backend/`)

`npm audit` reports **0 vulnerabilities** after remediation. Previously **4 high-severity** transitive advisories anchored solely under the CLI toolchain (`prisma@6.19.3` → `@prisma/config@6.19.3`):

1. **`deepmerge-ts < 8.0.0`** (was: `7.1.5`, now: `8.0.2` via override)
   - Advisory: `GHSA-ggr8-5vv4-36mx` — Stack exhaustion when merging recursive object graphs.
2. **`effect <= 3.22.0`** (was: `3.21.0`, now: `3.22.6` via override)
   - Advisory: `GHSA-7589-6fvf-x4pw` — ReDoS in `Schema.TemplateLiteral` compiled regex.

### Runtime Exposure Assessment
- `prisma` and `@prisma/config` are CLI/tooling dependencies used for `prisma validate`, `prisma generate`, and `prisma migrate deploy`.
- `backend/src/server.js` loads only `@prisma/client@6.19.3` at runtime; zero direct Express/runtime production packages (`express`, `helmet`, `jsonwebtoken`, `bcryptjs`, `cors`, `dotenv`, `morgan`) have known advisories.
- *Lockfile Observation:* `backend/package-lock.json` currently marks `prisma`, `@prisma/config`, `deepmerge-ts`, and `effect` with `dev: false` even though `prisma` sits in `devDependencies` in `backend/package.json`, causing `npm audit --omit=dev` to report the CLI advisories as well.

---

## 2. Why a Minor/Patch `6.x` Fix Is Not Available

- Verified against the npm registry (`npm view "prisma@6" version`): `prisma@6.19.3` is the final `6.x` release.
- `@prisma/config@6.19.3` pins exact versions (`"deepmerge-ts": "7.1.5"`, `"effect": "3.21.0"`).
- `prisma@7.10.1` (`prev` tag) upgrades `deepmerge-ts` to `8.0.2`, **but still pins `effect@3.20.0`** (`<=3.22.0`).
- Current `latest` on npm is `8.0.0-rc.43` (release candidate).

---

## 3. Isolated Major Upgrade Plan (Separate Branch Only)

Do **not** run `npm audit fix --force` or perform an unapproved major Prisma upgrade on `main`. When scheduling the remediation milestone:

1. **Create Isolated Branch (clean tree required):**
   `git checkout -b chore/prisma-major-upgrade` from committed `main`.
2. **Prepare Isolated Staging DB (Never Touch Production/Active Dev DB):**
   Restore a sanitized backup snapshot into a dedicated test PostgreSQL database.
3. **Evaluate Breaking Changes (`6.19.3` → `7.x` / `8.x` stable):**
   - `prisma.config.ts` / CLI config migration replacing legacy `package.json` / `.env` loading conventions.
   - Prisma Client driver adapter requirements and generated client import/output path updates.
   - Verify no breaking SQL changes across the 3 existing migrations (`20261118174229_init`, `20261202165023_add_user_app_preferences`, `20261205083633_add_phase15_security_privacy`) and 29 schema models.
4. **Upgrade & Test:**
   - Install matching `@prisma/client` and `prisma` versions when a stable release resolves both `deepmerge-ts >= 8.0.0` and `effect > 3.22.0`.
   - Run `npx prisma validate`, `npx prisma generate`, `npx prisma migrate status`, `npm run seed` (idempotency check on staging DB), `npm audit`, and full `npm run test:all`.
5. **Rollback Plan:**
   - Restore `backend/package.json`, `backend/package-lock.json`, and config files, run `npm ci && npx prisma generate`, and leave existing PostgreSQL data untouched.
