# AVELON — Stage 6.2.1.1.1 Security & Regression Report

---

## 1. Stage 6.2.1.1.1 Dedicated Suite (Scenarios A–H)

Command: `npx tsx server/tests/stage6-2-1-1-1-account-switch.test.ts`  
Result: **8/8 passed, 0 failed**

- **A.** Direct Customer A → B switch invalidates A and clears visible profile immediately — **PASS**
- **B.** Delayed GET response for Customer A after switch to B is discarded — **PASS**
- **C.** Offline failure uses only B's confirmed cache; never A's cache or Firebase `displayName`/`email` — **PASS**
- **D.** Logout while Customer A profile request is pending discards response — **PASS**
- **E.** Separate avatars, names, locations, and cached preferences stay strictly scoped — **PASS**
- **F.** Save started under Customer A blocked from updating B (client `shouldApplySaveResponse` guard + live server `409 sessionMismatch` check confirming Customer B untouched) — **PASS**
- **G.** Normal login, session restore, Firebase-only login, and profile editing work cleanly — **PASS**
- **H.** Service catalogue integrity remains **31 categories / 31 services / 157 active options** — **PASS**

---

## 2. Full Sequential Regression Run (All 17 Suites)

Command: sequential POSIX `sh` loop over `server/tests/*.test.ts`  
Result: **`ALL_SUITES_SUMMARY: passed=17 failed=0 total=17`**

---

## 3. Build, Type-Check & Security Rules Verification

| Check | Result |
|---|---|
| `compile_applet` (Vite production build) | **PASS** (`Build succeeded - the applet is compiled`) |
| `lint_applet` (`tsc --noEmit`) | **PASS** (`Linting completed successfully`, exit `0`) |
| `npx eslint firestore.rules` | **PASS** (exit `0`) |

---

## 4. Blocked / External Environment Checks (Unchanged)

- **Firestore Emulator**: `BLOCKED` (`NO_JAVA` in sandbox container)
- **Live Cloud Firestore / Firebase Storage IAM**: `BLOCKED`
- **Firebase Auth `identitytoolkit.googleapis.com`**: `BLOCKED` (disabled on Cloud project `1032735340555`)
- **Transactional Email (`RESEND_API_KEY` / `EMAIL_FROM`)**: `BLOCKED` (unconfigured)
- **Interactive Real-Browser / Device QA** (live Google account switching & network throttling): Not available in automated container
- **Git Commit / Push**: No `.git` directory exists in this container; commit SHA cannot be created directly here.
