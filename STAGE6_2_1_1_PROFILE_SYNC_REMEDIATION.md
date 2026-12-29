# AVELON — Stage 6.2.1.1 Profile Synchronization Remediation

---

## 1. Files Created / Modified

| File | Change Summary |
|---|---|
| `src/utils/profileState.ts` *(new)* | Pure, shared helpers: `validateAvatarUrl()`, `sanitizeMaskedPhone()`, `parsePreferencesCache()`, `buildProfileDisplayCache()`, `parseProfileDisplayCache()`, `mergeAuthoritativeProfile()`, `buildOfflineCachedProfile()`, `shouldApplyHydrationResponse()`, `clearAccountProfileStorage()`. |
| `server/controllers/authController.ts` | `handleGetProfile()` returns `serializeUser(req.user!)` directly (never stale `usersStore`). `handleUpdateProfile()` resolves authoritative user record via `resolveAuthoritativeUserRecord(uid)` before applying edits, preserving complete rollback on validation/persistence failure (`503`). |
| `src/utils/authApi.ts` | Added `fetchBackendProfile({ scopeOverride, firebaseIdToken })` and extended `updateCustomerProfile(input, { firebaseIdToken })` so both ordinary backend sessions and Firebase-only Google users use `GET`/`PATCH /api/auth/profile`. |
| `src/services/firestoreSync.ts` | Retired `syncUserProfileToFirestore()` to a documented no-op (no `setDoc`/`updateDoc`). Narrowed `ensureAndLoadUserProfile()` to non-authoritative security metadata flags only (no writes; does not return `fullName`, `phone`, `city`, `state`, `email`, or `language`). All Smart Vault, application, and cloud security sync helpers remain intact. |
| `src/components/GoogleCloudSyncCard.tsx` | Removed `syncUserProfileToFirestore()` call and unused `profile`/`lang` props. Updated status message to state that Cloud Sync covers Smart Vault metadata and applications while profile details sync via the Avelon backend. |
| `src/App.tsx` | Added single race-safe `hydrateAuthoritativeProfile()`, `handleSaveAuthoritativeProfile()`, `handleUpdatePreferences()`, and `handleRetryProfileSync()` guarded by `profileHydrationSeqRef` and `activeAccountIdRef`. Removed all calls to `ensureAndLoadUserProfile` and `syncUserProfileToFirestore`. Split `localStorage` into `avelon_prefs_v1_${id}` and masked `avelon_profile_cache_v1_${id}`. Removed legacy `STORAGE_KEYS.profile` and cleaned legacy keys on startup and logout. Added `profileSyncState` (`idle` / `loading` / `synced` / `offline_cached` / `error`) and `profileSyncError`. |
| `src/components/ProfileView.tsx` | Replaced direct `updateCustomerProfile` / `onUpdateProfile` with `onSaveProfile` and `onUpdatePreferences`. Avatar upload/Google-photo/remove and `twoFactorPreview` update preferences only. Added `validateAvatarUrl()` checks, fixed masked phone rendering via `sanitizeMaskedPhone()`, and added status banners (`loading`, `offline_cached`, `error`) with **Retry**. |
| `server/tests/stage6-2-1-1-profile-sot.test.ts` *(new)* | 12 automated checks covering source-of-truth merge, avatar validation, cache safety, race guard, static source audit, cross-instance journal freshness, Firebase-only profile updates, protected-field rejection, `503` rollback, global revocation, and `31 / 31 / 157` catalogue check. |

---

## 2. Final Profile Data Flow

1. **Login / Session Restore / Firebase Sign-In / Retry**
   - `App.tsx` calls `hydrateAuthoritativeProfile({ expectedAccountId, scopeOverride, firebaseIdToken, googlePhotoUrl, seedUser })`.
   - Monotonic `profileHydrationSeqRef` and `activeAccountIdRef` discard any out-of-order or previous-account response.
   - Confirmed server response (`GET /api/auth/profile`) merges with local preferences (`avelon_prefs_v1_${id}`) via `mergeAuthoritativeProfile()` — backend values **always** win, including intentionally empty strings.
   - On network failure (`status === 0`), displays non-sensitive `avelon_profile_cache_v1_${id}` flagged as `offline_cached` with **Retry**.
   - On `401` or `503`, surfaces explicit error banner with **Retry** without overwriting confirmed state.

2. **Profile Edit Save (`fullName`, `city`, `state`, `language`)**
   - `ProfileView` calls `onSaveProfile()` → `App.tsx` `handleSaveAuthoritativeProfile()` → `PATCH /api/auth/profile` (backend session or Firebase ID token).
   - Server validates strict allowlist, resolves authoritative record, persists atomically, and rolls back returning `503` on write failure.
   - Client updates state, masked display cache, and exits edit mode **only** after server confirmation.

3. **Avatar & UI Preferences (`avatarUrl`, `twoFactorPreview`)**
   - Handled exclusively via `onUpdatePreferences()` → `avelon_prefs_v1_${id}` (with `validateAvatarUrl()`).
   - Never sent to `PATCH /api/auth/profile` and never written to Firestore `users/{uid}`.

---

## 3. Field-by-Field Storage Map

| Field | Authoritative Store | Client `localStorage` | Notes |
|---|---|---|---|
| `fullName` | Backend persistence (`users`) | `avelon_profile_cache_v1_${id}` (display cache only) | Editable via `PATCH /api/auth/profile` |
| `email` | Backend persistence (`users`) | `avelon_profile_cache_v1_${id}` (display cache only) | Read-only; rejected in `PATCH` (`400`) |
| `phone` / `phoneMasked` | Backend persistence (`users.phoneMasked`) | `avelon_profile_cache_v1_${id}` (**masked only**) | Raw phone numbers are never stored in `localStorage` or audit logs |
| `city` | Backend persistence (`users`) | `avelon_profile_cache_v1_${id}` (display cache only) | Editable via `PATCH /api/auth/profile` |
| `state` | Backend persistence (`users`) | `avelon_profile_cache_v1_${id}` (display cache only) | Editable via `PATCH /api/auth/profile` |
| `language` | Backend persistence (`users`) | `avelon_profile_cache_v1_${id}` (display cache only) | `'en' \| 'hi'`; synced on profile save & hydration |
| `avatarUrl` | Client preferences only | `avelon_prefs_v1_${id}` | Validated (`https:` ≤1024 chars or raster JPEG/PNG/WebP base64 ≤200,000 chars) |
| `twoFactorPreview` | Client preferences only | `avelon_prefs_v1_${id}` | Preview toggle only; never mutates backend auth state |

---

## 4. Note on Language Toggle

Toggling `EN` / `हिंदी` in `ProfileView` immediately switches the UI language (`setLang`). Backend persistence of `language` occurs when the customer saves their profile via `PATCH /api/auth/profile`, avoiding unexpected writes or `503` errors while editing unsaved profile fields.
