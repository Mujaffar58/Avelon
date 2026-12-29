# AVELON — Stage 6.2.1.1 Profile Source-of-Truth Audit

**Base commit referenced**: `7669d73e8702b9f6d99068b5c3fac7509314d952` (no `.git` directory is present in the runtime container)  
**Scope**: Audit of all profile read/write/cache paths across frontend and backend prior to Stage 6.2.1.1 remediation.

---

## 1. Overlapping Profile Paths Identified

| Layer | File & Function | Previous Behavior | Risk |
|---|---|---|---|
| Client Firestore Read/Write | `src/services/firestoreSync.ts` (`ensureAndLoadUserProfile`) | Read/created `users/{uid}` directly in Firestore and overwrote `fullName`, `email`, `phone`, `city`, `state`, `avatarUrl`, `lang` in React state | Stale Firestore values could overwrite newer backend data |
| Client Firestore Write | `src/services/firestoreSync.ts` (`syncUserProfileToFirestore`) | Wrote `fullName`, `phoneMasked`, `city`, `state`, `avatarUrl`, `language` directly to Firestore `users/{uid}` | Diverged from backend `PATCH /api/auth/profile` |
| App Profile Update | `src/App.tsx` (`handleUpdateProfile`) | Fired `syncUserProfileToFirestore(next, lang)` with silent `.catch(() => undefined)` | Conflicting background writes, masked failures |
| Cloud Sync Card | `src/components/GoogleCloudSyncCard.tsx` (`handleSyncNow`) | Called `syncUserProfileToFirestore(profile, lang)` alongside Vault & Application sync | Could overwrite backend-updated profile fields |
| `localStorage` Cache | `src/App.tsx` (`avelon_profile_v1_${accountId}`) | Persisted the entire `UserProfile` object (including `phone`, `avatarUrl`, `twoFactorPreview`) and read it before authoritative backend fetch | Risked storing raw phone numbers & displaying stale fields |
| Backend Profile Read | `server/controllers/authController.ts` (`handleGetProfile`) | Preferred `usersStore.get(req.user!.id)` over `req.user!` | Potential stale process-local cache read in multi-instance deployments |
| Backend Profile Update | `server/controllers/authController.ts` (`handleUpdateProfile`) | Read `usersStore.get(req.user!.id)` directly before applying patch | Potential stale base record across instances |
| Firebase-Only Auth | `src/utils/authApi.ts` | `fetchCurrentSession` and `updateCustomerProfile` did not accept a `firebaseIdToken` option | Firebase-only users bypassed backend profile API |
| Masked Phone Display | `src/components/ProfileView.tsx` | Rendered `` `+91 ${profile.phone}` `` when `maskSensitiveIds` was off | Double-prefixed already-masked backend phone values |

---

## 2. Unrelated Firestore Sync Preserved (Do Not Remove)

The following Firestore helpers remain intact and outside the profile source-of-truth retirement:
- Smart Vault sync (`syncVaultDocToFirestore`, `loadVaultDocsFromFirestore`)
- Application sync (`syncApplicationToFirestore`, `loadMyApplicationsFromFirestore`)
- Cloud security metadata (`loadCloudSecurityState` / MPIN & password flags)

---

## 3. Target Source-of-Truth Contract

- **Backend-managed authoritative fields**: `fullName`, `email` (read-only), `phone` (stored & returned strictly as `phoneMasked`), `city`, `state`, `language` (`'en' | 'hi'`), `updatedAt`.
- **Single authoritative API**: `GET /api/auth/profile` and `PATCH /api/auth/profile` (supporting both backend cookie/Bearer sessions and verified Firebase ID tokens with `X-Avelon-Auth-Type: firebase`).
- **Presentation/preferences (client-only)**: `avatarUrl` (validated HTTPS or raster data URL) and `twoFactorPreview`.
- **Display cache (offline-only)**: User-ID-scoped non-sensitive snapshot with masked phone only; cleared on logout/account switch; never overwrites confirmed backend responses.
