# AVELON — Stage 6.3.1 Regression Test Report

- **Base Commit Reference**: `2e44dc5bbee0325a346ff6922954ab4a128fa711` (`NO_DOT_GIT` inside build container)
- **Overall Automated Test Result**: **19 / 19 suites PASSED** (all executed in isolated temporary `local_journal` sandboxes with zero real customer PII and zero live Razorpay charges)
- **Build & Static Analysis**:
  - `compile_applet` (`vite build && npm run build:server`): **PASS**
  - `lint_applet` (`tsc --noEmit`): **PASS** (exit `0`)
  - `npx eslint firestore.rules`: **PASS** (exit `0`)
  - `node --check dist-server/server.js`: **PASS** (exit `0`)

---

## Executed 15 Required Stage 6.3.1 Scenarios

All 15 required scenarios are implemented and executed inside `server/tests/stage6-3-1-remediation.test.ts` (10 test blocks covering all 15 items; **10 passed, 0 failed**) plus verified across existing suites:

| # | Required Scenario | Result | Verification Type |
|---|---|---|---|
| 1 | Partial-refund revenue reconciliation (`FIN-01`) | **PASS** | Executed HTTP + webhook + analytics check |
| 2 | Full-refund accounting (`FIN-01`) | **PASS** | Executed HTTP + webhook + analytics check |
| 3 | Duplicate refund prevention (`FIN-01` & `FIN-03`) | **PASS** | Executed idempotency key + duplicate webhook replay |
| 4 | Admin refund authorization (`FIN-03`) | **PASS** | Executed RBAC `403` (customer/partner/staff), live-mode `403`, unconfigured `503` |
| 5 | Refund webhook reconciliation (`FIN-03`) | **PASS** | Executed `refund.processed` settling pending request & `refund.failed` |
| 6 | Manual payment verification evidence (`OPS-01`) | **PASS** | Executed missing-evidence `400`, valid metadata persistence, duplicate UTR `409` |
| 7 | Locked-account enforcement for Firebase auth (`SEC-01`) | **PASS** | Executed via `setFirebaseTokenVerifierForTest` (`403` on user & restriction lock) |
| 8 | Locked-account enforcement for opaque sessions (`SEC-01`) | **PASS** | Executed via opaque Bearer token (`403` on user & restriction lock) |
| 9 | Partner suspension (`OPS-02`) | **PASS** | Executed session revoke (`401`), re-login operational blocks (`403`), assignment block (`400`) |
| 10 | Partner reactivation (`OPS-02`) | **PASS** | Executed transition, login restore, `lifecycleHistory` preservation |
| 11 | Existing assignment restrictions (`OPS-02`) | **PASS** | Executed open-assignment flag policy & explicit `reassignTo: 'Internal Ops'` |
| 12 | Paginated application listings (`SCALE-01`) | **PASS** | Executed full multi-page traversal on admin & customer endpoints (0 dupes/gaps) |
| 13 | Paginated payout records & payment ledger & tickets (`SCALE-01`/`FIN-02`) | **PASS** | Executed multi-page ticket, payout, and payment ledger checks + secret hygiene |
| 14 | PWA caching behaviour (`PERF-01`) | **PASS** | Source check on `vite.config.ts` + direct inspection of built `dist/sw.js` |
| 15 | Production build and startup (`OPS-03`) | **PASS** | Executed `validateStartupEnvironment`, `npm run build`, `node --check`, prod abort smoke test |

---

## Full Suite Execution Summary (19 / 19 PASS)

1. `server/tests/stage3-1-persistence.test.ts` — PASS
2. `server/tests/stage3-security.test.ts` — PASS
3. `server/tests/stage5-1-integrity.test.ts` — PASS
4. `server/tests/stage5-2-1-webhook-integrity.test.ts` — PASS
5. `server/tests/stage5-2-payment-integrity.test.ts` — PASS
6. `server/tests/stage5-remediation.test.ts` — PASS *(updated CTR-02 fixture to pass required UTR & reason for OPS-01)*
7. `server/tests/stage6-1-1-remediation.test.ts` — PASS
8. `server/tests/stage6-1-2-1-1-missing-journal.test.ts` — PASS
9. `server/tests/stage6-1-2-1-2-sentinel-durability.test.ts` — PASS
10. `server/tests/stage6-1-2-1-global-revocation.test.ts` — PASS
11. `server/tests/stage6-1-2-remediation.test.ts` — PASS
12. `server/tests/stage6-1-remediation.test.ts` — PASS
13. `server/tests/stage6-2-1-1-1-account-switch.test.ts` — PASS
14. `server/tests/stage6-2-1-1-profile-sot.test.ts` — PASS
15. `server/tests/stage6-2-1-validation.test.ts` — PASS
16. `server/tests/stage6-2-validation.test.ts` — PASS
17. `server/tests/stage6-3-1-remediation.test.ts` — PASS (**10/10**)
18. `server/tests/stage6-3-business-ops.test.ts` — PASS (**8/8**)
19. `server/tests/stage6-e2e-validation.test.ts` — PASS (**26/26**) *(updated manual verify fixture for OPS-01 and lockout assertion to `403` for SEC-01)*

---

## Explicitly Blocked / Non-Executed External Checks

- **Firestore Emulator Rules Tests**: Blocked (`NO_JAVA` in container).
- **Live Cloud Firestore / Storage IAM Probe**: Not executed (sandbox container).
- **Live Firebase Auth (`identitytoolkit.googleapis.com`)**: Externally disabled on project `1032735340555`.
- **Live Razorpay TEST API Refund Call**: Blocked (no `RAZORPAY_KEY_ID`/`RAZORPAY_KEY_SECRET` configured; transport verified via test hook only).
- **Transactional Email (`RESEND_API_KEY` / `EMAIL_FROM`)**: Unconfigured.
- **Physical-Device Mobile Browser QA & Lighthouse Trace**: Not available in headless build container.
