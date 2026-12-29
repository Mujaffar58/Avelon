# AVELON — Stage 6.3 Security & Privacy Report

**Stage:** 6.3 — Security, Privacy, Access Control & Rules Regression Audit

---

## 1. Security & Privacy Controls Reassessed

| Control Area | Verification Method | Status | Notes |
|---|---|---|---|
| **Global session revocation & `authSecurityVersion`** | Automated Integration (`stage6-1-2-1*`) | **PASS** | Cross-instance authoritative validation + fail-closed `503` |
| **Missing-journal & sentinel durability fail-closed** | Automated Integration (`stage6-1-2-1-1`, `stage6-1-2-1-2`) | **PASS** | No fallback to stale in-memory stores |
| **Account-switch profile leakage & identity mismatch (`409`)** | Automated Integration (`stage6-2-1-1`, `stage6-2-1-1-1`) | **PASS** | Strict account generation refs, zero Firebase fallback synthesis |
| **RBAC least-privilege matrix** | Source Audit + Automated Integration (`stage6-3`, `stage6-e2e`) | **PASS** | `staff` cannot edit catalogue, approve partners, settle payouts, or verify payments |
| **Contact-consent enforcement & encrypted phone reveal** | Automated Integration (`stage6-1-1`, `stage6-2`, `stage6-3`) | **PASS** | Owner-only consent grant/withdrawal; encrypted phone dropped on withdrawal; reveal audited without raw phone number |
| **Smart Vault encryption, magic-byte validation & download audit** | Automated Integration (`stage6-3` **SEC-01**) | **PASS** (Fixed **SEC-01**) | AES-256-GCM encryption, `no-store, private`, `nosniff`, `vault_file_accessed` audit logged without plaintext bytes |
| **Firestore Security Rules (`firestore.rules`)** | Static ESLint (`npx eslint firestore.rules`) | **PASS** (Emulator **BLOCKED**) | Exit 0; runtime emulator test blocked (`NO_JAVA`) |
| **Firebase Storage Security Rules (`storage.rules`)** | Source Audit | **PASS** (Live **BLOCKED**) | `/encrypted-vault/**` deny-all client access; `/users/{uid}/vault/*` owner/admin only, PDF/JPEG/PNG ≤5 MB; partner reads server-mediated |
| **Password recovery non-enumeration & persist-before-send** | Automated Integration (`stage6-1-2`) | **PASS** (Email send **BLOCKED**) | Live delivery requires `RESEND_API_KEY` / `EMAIL_FROM` |
| **Opaque-session `locked` restriction check** | Source Audit (`server/middleware/auth.ts:395`) | **GAP** (**SEC-02**, Low) | Checks `disabled` and `deletion_requested`, not `restriction?.status === 'locked'` |
| **CSRF & cookie security** | Source Audit (`server/middleware/auth.ts`) | **PASS** | Scoped `HttpOnly` cookies, `SameSite=None; Secure; Partitioned` in HTTPS, `isSameOriginMutation` on cookie mutations |
| **Secret handling & audit-log hygiene** | Automated Integration + Source Audit | **PASS** | Zero hardcoded credentials; audit logs exclude raw phones, passwords, tokens, and document plaintext |

---

## 2. Stage 6.3 Security & Privacy Findings

### SEC-01 — Smart Vault Decrypted Access Not Audited (**FIXED: Y**)
- **Severity:** Medium
- **Affected Files:** `server/controllers/vaultController.ts`, `server/types/index.ts`
- **Actual Impact (Before Fix):** No audit trail existed when an owner, assigned partner, or admin viewed/downloaded decrypted sensitive identity documents.
- **Correction Applied:** Added `'vault_file_accessed'` to `AuditAction` and logged metadata-only read events (`fileId`, `mimeType`, byte length) with `flushOperationalStateAsync()`.
- **Test Evidence:** `stage6-3-business-ops.test.ts` (`SEC-01`) PASS.
- **Remaining Limitation:** Monitor Firestore audit write volume under heavy document review workloads.

### SEC-02 — Asymmetric `locked` Restriction Enforcement (**FIXED: N**)
- **Severity:** Low
- **Affected Files:** `server/middleware/auth.ts:395-401` vs `576-582`
- **Reproduction Steps:** Compare `validateSessionTokenAuthoritative()` (opaque session path) with the Firebase bearer branch in `authenticateRequest()`.
- **Actual Impact:** Firebase tokens are blocked (`403`) when `restriction?.status === 'locked'`, whereas opaque sessions only block `disabled` and `deletion_requested`.
- **Root Cause:** `locked` status is primarily used for temporary login-attempt lockout, and wasn't mirrored into `validateSessionTokenAuthoritative()`.
- **Recommended Correction:** Distinguish administrative account lock from temporary failed-login lockout and enforce admin locks uniformly on both auth paths.
- **Fixed:** N (Low severity; documented).
- **Test Evidence:** Source audit of `server/middleware/auth.ts`.

### ENV-01 — External Security Infrastructure Blockers (**FIXED: N — External**)
- **Severity:** High (Release Blocker for Public Production)
- **Blocked Items:**
  - **Firestore Emulator runtime tests:** `BLOCKED` (`NO_JAVA` in container).
  - **Live Cloud Firestore / Firebase Storage IAM access:** `BLOCKED` (no live service account / ADC).
  - **Firebase Auth `identitytoolkit.googleapis.com`:** `BLOCKED` (API disabled on Cloud project `1032735340555`).
  - **Transactional email (`RESEND_API_KEY` / `EMAIL_FROM`):** `BLOCKED`.
  - **Live Razorpay gateway:** Intentionally disabled.
