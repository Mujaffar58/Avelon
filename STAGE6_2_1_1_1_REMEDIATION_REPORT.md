# AVELON — Stage 6.2.1.1.1 Remediation Report

---

## 1. Files Modified / Added

| File | Remediation Applied |
|---|---|
| `src/utils/profileState.ts` | Removed Firebase `displayName`/`email` synthesis from `buildOfflineCachedProfile()`; added email-consistency verification on offline cache reads; added `hasIdentityMismatch()`; extended `shouldApplyHydrationResponse()` with generation, exact `userId`, and email verification; added `shouldApplySaveResponse()`. |
| `src/utils/authApi.ts` | Added `skipBackendIdentityHeaders` to `request()` so Firebase ID token requests never inherit stale backend `Authorization`, `X-Avelon-Expected-User`, or `X-Avelon-Expected-Role` headers. Added `expectedAccountId` and `scopeOverride` support on `fetchBackendProfile()` and `updateCustomerProfile()` so backend-session mismatches fail closed with server `409 sessionMismatch`. |
| `src/App.tsx` | Added `accountGenerationRef`, `prevFirebaseUidRef`, `invalidatePendingAccountRequests()`, and `clearVisibleCustomerState()`. Established `activeAccountIdRef.current` synchronously before starting any request. Immediately clears previous account visible profile, errors, vault, applications, receipt, and lock flags on direct A→B backend switch, direct Firebase UID switch, identity mismatch, session mismatch (`409`), and logout. Removed all Firebase `displayName`/`email` offline fallbacks. Guarded `hydrateAuthoritativeProfile()`, `handleSaveAuthoritativeProfile()`, `handleRetryProfileSync()`, session restore, Firebase `getIdToken()`, and `loadVaultDocsFromFirestore()` against stale generations and cross-account completions. |
| `src/components/ProfileView.tsx` | Reset `editing`, `draft`, `saveError`, `savedNotice`, `photoError`, `photoBusy`, `savingProfile`, and `revealedIds` immediately on account change (`viewAccountKey`), and ignored stale `handleSave()` completions belonging to a previous account. |
| `server/tests/stage6-2-1-1-profile-sot.test.ts` | Updated test 3 to assert `buildOfflineCachedProfile()` returns `null` when no confirmed backend cache exists. |
| `server/tests/stage6-2-1-1-1-account-switch.test.ts` *(new)* | Added automated tests covering scenarios **A through H**. |

---

## 2. Preserved Modules (Unchanged)

- Backend Express routes, architecture, and authentication enforcement (`409 sessionMismatch` intact).
- Firebase configuration and Firestore rules (`firestore.rules`).
- Smart Vault and application Firestore sync workflows.
- Admin Console and Partner Desk workflows.
- Payment and Razorpay TEST workflows.
- Service catalogue and pricing (**31 categories / 31 services / 157 active options**).
- Profile UI layout, avatar editing, and language controls.
