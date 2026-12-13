# CareSphere — Comprehensive Manual Browser QA Checklist

**Automation Status (`2026-12-13`):** Browser automation (`Chrome DevTools DevToolsActivePort`, `playwright`, `puppeteer`) is **UNAVAILABLE** in the current execution environment.  
**Rule:** Every interactive browser case below is explicitly marked **`NOT TESTED`** until executed live by a human QA reviewer in Chrome/Edge. None are marked `PASS` from automated API/unit tests alone.

---

## Start Local Server (Single-Origin Mode)

```powershell
cd backend
$env:SERVE_FRONTEND = "true"
npm start
```

Open Chrome/Edge with **DevTools → Console & Network** open before interacting with:
- `http://localhost:5000/index.html`
- `http://localhost:5000/onboarding.html`
- `http://localhost:5000/features/index.html`

> **Note:** `GET /` returns API health/welcome JSON intentionally; open `/index.html` for the CareSphere web application.

---

## Outcome Legend

- **`PASS`** — Verified interactively in a real browser with zero unexpected console/CSP/network errors.
- **`FAIL`** — Unexpected functional, visual, or security behavior observed.
- **`BLOCKED`** — Blocked by missing external credentials/provider approval (expected for unconfigured external providers).
- **`NOT TESTED`** — Not yet executed interactively in a live browser.

---

## 1. Authentication Journeys (Section 3.1)

| ID | Test Case | Status | Notes |
|---|---|---|---|
| `AUTH-01` | Landing page clearly separates **Sign In** (existing accounts) from **Create Account** (OTP onboarding) | `NOT TESTED` | — |
| `AUTH-02` | Sign In with registered mobile/email + valid password enters Patient Dashboard directly (skips Profile Method) | `NOT TESTED` | — |
| `AUTH-03` | Mobile OTP Sign In: request OTP, verify code, enter dashboard directly | `NOT TESTED` | — |
| `AUTH-04` | Invalid credentials / invalid OTP / expired OTP / rate limit (`429`) render readable error banners (never `[object Object]` or stack traces) | `NOT TESTED` | — |
| `AUTH-05` | Forgot Password OTP flow resets password and invalidates prior sessions | `NOT TESTED` | — |
| `AUTH-06` | Sign Out calls logout, clears JWT `sessionStorage` + memory Vault cache, and blocks protected endpoints cleanly | `NOT TESTED` | — |

## 2. Registration & 9-Role Onboarding (Section 3.2)

| ID | Test Case | Status | Notes |
|---|---|---|---|
| `REG-01` | Create Account Step 1 (Full Name + Mobile) → Step 2 (6-digit OTP verification; local dev preview code only in non-prod) | `NOT TESTED` | — |
| `REG-02` | Existing mobile entered in Create Account routes directly to `EXISTING_LOGIN` rather than creating duplicate account | `NOT TESTED` | — |
| `REG-03` | Step 3 **Choose Profile Method**: Option A (**Aadhaar**) shows honest `BLOCKED_EXTERNAL_ACCESS` notice; Option B (**Manual**) active | `NOT TESTED` | — |
| `REG-04` | Step 4 **Choose Your Role**: all **9 roles** appear; **Continue** stays disabled until selection; selection persists across Back/Next | `NOT TESTED` | — |
| `REG-05` | Selecting `Patient / Citizen` proceeds to create only `role = PATIENT` server-side | `NOT TESTED` | — |
| `REG-06` | Selecting `Doctor`, facility staff, `Ambulance Staff`, `Blood Bank Staff`, `Pharmacy / Medical Supplier`, or `Government` displays organizational verification notice (creates zero DB accounts) | `NOT TESTED` | — |
| `REG-07` | Selecting `System Administrator` displays **Restricted Role — Public Self-Registration Disabled** warning | `NOT TESTED` | — |
| `REG-08` | **Basic Information** (`Step 5`) displays `← Choose Your Role` (Manual) or `← Authorized eKYC` (Aadhaar), `← Back` on later steps, `Skip` (demo-only), and `Save & continue` — with **NO "Save for later"** button | `NOT TESTED` | — |
| `REG-09` | Demo **Skip** advances UI walkthrough without marking unverified OTP/role steps verified or creating an account | `NOT TESTED` | — |
| `REG-10` | Explicit **Consent** checkboxes are unchecked by default; **Review Profile** + **Create Patient Account** lands authenticated in dashboard | `NOT TESTED` | — |

## 3. Core Healthcare Modules (Section 3.3)

| ID | Test Case | Status | Notes |
|---|---|---|---|
| `HC-01` | **Hospitals & Beds:** City switcher (`Bengaluru` active vs upcoming cities empty notice), facility/category/distance filters, live telemetry notice (`not live HMS`) | `NOT TESTED` | — |
| `HC-02` | **Doctors & Appointments:** Specialty/search filters, future booking succeeds (`201`), past-date (`400`) & duplicate active slot (`409`) show clean errors, My Booked Appointments lists booking | `NOT TESTED` | — |
| `HC-03` | **Blood Banks:** Group filter (`A+`–`O-`) and staff-only update guard (`403` for patients) | `NOT TESTED` | — |
| `HC-04` | **Medicines:** Search query, in-stock filter, Jan Aushadhi / provider filter | `NOT TESTED` | — |
| `HC-05` | **Ambulance & Emergency SOS:** `108` / `112` dial links, `Local preview — no real dispatch` notices, dispatch submission + scoped tracking screen, normalized network error handling | `NOT TESTED` | — |
| `HC-06` | **Integration Status:** Staff/admin view shows `BLOCKED_EXTERNAL_ACCESS` honestly for unconfigured external providers without leaking secrets | `NOT TESTED` | — |

## 4. Private Health Vault & Break-Glass (Section 3.4)

| ID | Test Case | Status | Notes |
|---|---|---|---|
| `HV-01` | Signed-out Health Vault renders auth guard with zero private medical records leaked | `NOT TESTED` | — |
| `HV-02` | Patient views medical profile, prescriptions, lab reports (`Download PDF Copy` shows honest preview-only toast) | `NOT TESTED` | — |
| `HV-03` | Encrypted upload (`.pdf`/`.png`/`.jpg` `<= 5 MB`), invalid file rejection, authorized download, and delete | `NOT TESTED` | Never upload real PHI during testing |
| `HV-04` | **Consent & Access Log** tab: generate/revoke 6-digit clinician pass, inspect Privacy Policy, view **Active & Recent Clinician Access Grants** and **Medical Record Access History** | `NOT TESTED` | — |
| `HV-05` | **Break-Glass Access:** Clinician/responder request UI (`DOCTOR` / `AMBULANCE_STAFF`), patient audit view, and Administrator review UI (`ADMINISTRATOR` only) enforce RBAC and mandatory reason/case reference | `NOT TESTED` | Covers Part 7 Break-Glass workflow UI |

## 5. Assistant, Preferences, Themes & Localization (Section 3.5)

| ID | Test Case | Status | Notes |
|---|---|---|---|
| `UX-01` | **Ask CareSphere** floating chatbot answers grounded city queries, handles offline gracefully, and coordinates without overlapping **CareGuide** Help Center drawer | `NOT TESTED` | — |
| `UX-02` | **Profile & Settings:** Profile edit & password change work cleanly and persist preferences | `NOT TESTED` | — |
| `UX-03` | **Themes & Accessibility:** Light / Dark / System Default, Font Size (`small`/`default`/`large`), High Contrast, Reduced Motion, Compact Density persist across reload | `NOT TESTED` | — |
| `UX-04` | **Localization:** Switching `English` (`en`), `Kannada` (`kn`), and `Hindi` (`hi`) updates labels cleanly without layout breakage | `NOT TESTED` | — |

## 6. Responsive & Accessibility Verification (Section 3.6)

| ID | Test Case | Status | Notes |
|---|---|---|---|
| `A11Y-01` | Desktop (`>=1280px`), Tablet (`768px`), and Mobile (`390 × 844`) viewports have zero horizontal overflow and no clipped action buttons | `NOT TESTED` | — |
| `A11Y-02` | Keyboard navigation (`Tab`/`Shift+Tab`/`Enter`/`Escape`), visible focus rings, form labels, and `>=44px` mobile touch targets | `NOT TESTED` | — |

## 7. Browser Console, CSP & Storage Security Verification (Section 3.7)

| ID | Test Case | Status | Notes |
|---|---|---|---|
| `SEC-01` | Zero CSP violations, inline script blocks, CORS errors, unexpected redirects, or mixed-content warnings on `/index.html`, `/onboarding.html`, and `/features/index.html` | `NOT TESTED` | — |
| `SEC-02` | `localStorage` and `sessionStorage` contain zero Health Vault medical records, zero doctor pass codes, and zero raw secrets; Vault clears immediately on Sign Out | `NOT TESTED` | — |

---

## Discovered Limitation / Open Items Log

- **Environment Limitation (Browser Automation):** Automated browser execution could not run (`DevToolsActivePort` absent, `playwright` and `puppeteer` not installed). All UI cases above remain `NOT TESTED` and require live human verification.
- **Root Path Behavior:** Accessing `http://localhost:5000/` returns API welcome JSON even when `SERVE_FRONTEND=true`; testers must open `/index.html`, `/onboarding.html`, or `/features/index.html`.
- **Single-Origin Style CSP:** Under audit (see Part 6 for inline style extraction / strict CSP progress).
