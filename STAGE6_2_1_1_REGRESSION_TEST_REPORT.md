# AVELON — Stage 6.2.1.1 Regression Test Report

---

## 1. Stage 6.2.1.1 Dedicated Suite

Command: `npx tsx server/tests/stage6-2-1-1-profile-sot.test.ts`  
Result: **12/12 passed, 0 failed**

1. Authoritative merge overrides stale cache including empty strings — **PASS**
2. Avatar URL validator blocks unsafe schemes, SVG, malformed, oversized — **PASS**
3. Display cache masks phones, recovers from corrupt JSON, clears cleanly — **PASS**
4. Hydration sequence guard blocks stale responses & cross-account leaks — **PASS**
5. Conflicting client Firestore profile writes retired; unrelated sync intact — **PASS**
6. Login, `/auth/me`, and `/auth/profile` match and hide secrets/raw phone — **PASS**
7. Profile update persists & rejects protected/presentation/unknown fields — **PASS**
8. `GET`/`PATCH /api/auth/profile` never serves stale in-memory cache across instances — **PASS**
9. Cross-customer isolation & Firebase-only user materialization — **PASS**
10. Persistence write failure returns `503` and rolls back cleanly (`chmod 0o555` `EACCES`) — **PASS**
11. Journal restart durability & deletion global revocation (`401`) — **PASS**
12. Service catalogue integrity preserved (**31 categories / 31 services / 157 active options**) — **PASS**

---

## 2. Full Sequential Regression Run (All 16 Suites)

Command: sequential POSIX `sh` loop over `server/tests/*.test.ts`  
Result: **`ALL_SUITES_SUMMARY: passed=16 failed=0 total=16`**

Suites executed:
- `stage3-1-persistence.test.ts` — PASS
- `stage3-security.test.ts` — PASS
- `stage5-1-integrity.test.ts` — PASS
- `stage5-2-1-webhook-integrity.test.ts` — PASS
- `stage5-2-payment-integrity.test.ts` — PASS
- `stage5-remediation.test.ts` — PASS
- `stage6-1-1-remediation.test.ts` — PASS
- `stage6-1-2-1-1-missing-journal.test.ts` — PASS
- `stage6-1-2-1-2-sentinel-durability.test.ts` — PASS
- `stage6-1-2-1-global-revocation.test.ts` — PASS
- `stage6-1-2-remediation.test.ts` — PASS
- `stage6-1-remediation.test.ts` — PASS
- `stage6-2-1-1-profile-sot.test.ts` — PASS *(re-run after TypeScript fixture fix: 12/12 PASS)*
- `stage6-2-1-validation.test.ts` — PASS
- `stage6-2-validation.test.ts` — PASS
- `stage6-e2e-validation.test.ts` — PASS

---

## 3. Build, Type-Check, and Rules Validation

| Check | Result |
|---|---|
| `compile_applet` (Vite production build) | **PASS** (`Build succeeded - the applet is compiled`) |
| `lint_applet` (`tsc --noEmit`) | **PASS** (`Linting completed successfully`, exit `0`) |
| `npx eslint firestore.rules` | **PASS** (exit `0`) |
| Active Catalogue (`31 / 31 / 157`) | **PASS** |

*Note*: On the initial `tsc --noEmit` run, test fixture 1 in `server/tests/stage6-2-1-1-profile-sot.test.ts` was missing `policyVersion` and `purposes` on the mock `ConsentRecord`. Zero production code errors were reported. After fixing the mock fixture, `stage6-2-1-1-profile-sot.test.ts`, `compile_applet`, and `lint_applet` all passed cleanly.
