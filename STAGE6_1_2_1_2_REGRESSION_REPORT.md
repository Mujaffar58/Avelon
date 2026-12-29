# AVELON — Stage 6.1.2.1.2 Regression Report

- **Total Automated Suites Executed**: **13 / 13**
- **Total Assertions Passed**: **157 / 157** (0 failed)
- **TypeScript (`tsc --noEmit`)**: **PASS** (exit 0)
- **Vite Production Build (`compile_applet`)**: **PASS** (`Build succeeded - the applet is compiled`)
- **Firestore Rules ESLint (`npx eslint firestore.rules`)**: **PASS** (exit 0)
- **Catalogue Integrity**: **31 active categories, 31 active services, 157 active options** (preserved unchanged)

---

## Suite-by-Suite Results

| # | Test Suite | Result | Exit | Notes |
|---|---|---|---|---|
| 1 | `server/tests/stage6-1-2-1-2-sentinel-durability.test.ts` | **8 / 8 passed** | `0` | Real non-root `chmod 0o555` + 5 fault hooks + 2-subprocess lock + rollback guard + `31/31/157` |
| 2 | `server/tests/stage6-1-2-1-1-missing-journal.test.ts` | **8 / 8 passed** | `0` | Missing journal fail-closed + subprocess restart + corrupt preservation + Firestore outage |
| 3 | `server/tests/stage6-1-2-1-global-revocation.test.ts` | **10 / 10 passed** | `0` | Two-process shared revocation + corrupt fail-closed + rules check + `31/31/157` |
| 4 | `server/tests/stage6-1-2-remediation.test.ts` | **8 / 8 passed** | `0` | Consent + multi-instance password reset replay + Firestore ACID tx + `31/31/157` |
| 5 | `server/tests/stage6-1-1-remediation.test.ts` | **13 / 13 passed** | `0` | RBAC, privacy, single-use reset tokens, zero direct client Firestore fallbacks |
| 6 | `server/tests/stage6-1-remediation.test.ts` | **15 / 15 passed** | `0` | Multi-message tickets, internal note segregation, closed ticket protection |
| 7 | `server/tests/stage6-e2e-validation.test.ts` | **26 / 26 passed** | `0` | Customer/Admin/Partner E2E, RBAC, headers, restart, backup/restore, `31/31/157` |
| 8 | `server/tests/stage5-2-1-webhook-integrity.test.ts` | **10 / 10 passed** | `0` | Webhook validation order, refund/failure currency & amount integrity |
| 9 | `server/tests/stage5-2-payment-integrity.test.ts` | **7 / 7 passed** | `0` | Payment state machine, ownership checks, late failure ignored |
| 10 | `server/tests/stage5-1-integrity.test.ts` | **8 / 8 passed** | `0` | HMAC/currency/amount/cross-tx webhook integrity, broadcast isolation |
| 11 | `server/tests/stage5-remediation.test.ts` | **15 / 15 passed** | `0` | Core payment/RBAC/webhook remediation |
| 12 | `server/tests/stage3-security.test.ts` | **16 / 16 passed** | `0` | Primary assertions + subprocess restart checks (session/vault/webhook/lock) |
| 13 | `server/tests/stage3-1-persistence.test.ts` | **13 / 13 passed** | `0` | `localJournalPassed: 3`, `contractDriverPassed: 10` (live/emulator flags honestly `false`) |

## Build & Static Verification
- `compile_applet`: `Build succeeded - the applet is compiled`
- `lint_applet` (`tsc --noEmit`): `Linting completed successfully` (exit 0)
- `npx eslint firestore.rules`: exit 0 (`ESLINT_RULES_OK`)
- No unrelated UI, payment, WhatsApp, or catalogue modules were modified.
