# AVELON — Stage 6.2.1.1 Security & Account Isolation Report

---

## 1. Security Controls Verified

| Control | Verification | Result |
|---|---|---|
| Cross-instance stale-cache prevention | Out-of-band update to durable journal + valid `integritySha256` + sentinel hash while poisoning local `usersStore` cache; `GET` & `PATCH /api/auth/profile` read authoritative journal values | PASS |
| Journal integrity & sentinel protection | Raw journal modification without recomputing `integritySha256` / sentinel failed closed (`503`, `state_journal_corrupt_preserved` / `state_journal_sentinel_invalid_preserved`) | PASS |
| Protected & unknown field rejection | `PATCH /api/auth/profile` rejects `email`, `role`, `isAdmin`, `status`, `id`, `userId`, `authSecurityVersion`, `passwordHash`, `consent`, `partnerDetails`, `avatarUrl`, `twoFactorPreview`, and arbitrary unknown keys (`400`) | PASS |
| Input validation | Rejects `fullName` <2 chars, invalid `phone`, invalid `language` (`400`) | PASS |
| Cross-customer isolation | Customer B `GET /api/auth/profile` returns strictly Customer B's record; Customer A data absent | PASS |
| Firebase-only user support | Verified Firebase ID token (`X-Avelon-Auth-Type: firebase`) hydrates and updates via `GET`/`PATCH /api/auth/profile` cleanly | PASS |
| Persistence failure rollback | Non-root `chmod 0o555` forced real `EACCES` on write; `PATCH /api/auth/profile` returned `503` and left previous name unchanged | PASS |
| Account deletion & global revocation | `POST /api/privacy/delete-request` revoked active session; subsequent `GET` and `PATCH /api/auth/profile` returned `401` | PASS |
| Phone masking & clean audit logs | `phoneMasked` returned strictly masked (`+91 •••••• 2345`); `profile_updated` audit records contain no raw phone numbers or secrets | PASS |
| `localStorage` data hygiene | Display cache masks raw phone numbers (`sanitizeMaskedPhone`), handles corrupt JSON safely, clears account keys and legacy `avelon_profile_v1*` keys on logout/startup | PASS |
| Avatar URL sanitization | Blocks `javascript:`, `vbscript:`, `http:`, `data:image/svg+xml`, `data:text/html`, whitespace/control chars, HTTPS URLs >1024 chars, and data URLs >200,000 chars | PASS |
| Async race & account-switch guard | `shouldApplyHydrationResponse()` rejects stale sequence numbers, previous-account responses after account switch, and responses arriving after logout | PASS |
| Firestore security rules lint | `npx eslint firestore.rules` | PASS (exit `0`) |

---

## 2. External Blockers (Unchanged, Honestly Reported)

- **Firestore Emulator**: `BLOCKED` (`NO_JAVA` in sandbox container).
- **Live Cloud Firestore / Firebase Storage IAM**: `BLOCKED`.
- **Firebase Auth `identitytoolkit.googleapis.com`**: `BLOCKED` (disabled on Cloud project `1032735340555`; server refresh-token revocation logs `firebase_refresh_revoke_unavailable`).
- **Transactional Email (`RESEND_API_KEY` / `EMAIL_FROM`)**: `BLOCKED` (unconfigured).
- **Live Razorpay**: Intentionally disabled (`rzp_test_` only).
- **Interactive Real-Browser / Device QA**: Not available inside automated sandbox execution.
- **Git Repository Metadata**: No `.git` directory exists in the container; direct `git commit` / `git push` and commit SHA generation cannot run here.
