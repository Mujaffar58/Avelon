# AVELON — Stage 6.2.1.1.1 Account-Switch Profile Leakage Audit

**Base commit referenced**: `fcd5ab6c69e0ffa882aebe8354fb7e8c717df34b` (no `.git` directory is present inside the runtime container)  
**Scope**: Independent source audit of account switching, async profile hydration, profile saving, Firebase/backend identity consistency, and logout cleanup.

---

## 1. Confirmed Leakage & Identity Defects Found

| ID | Severity | Location | Root Cause |
|---|---|---|---|
| AS-1 | **HIGH** | `src/App.tsx` (`hydrateAuthoritativeProfile`) | When switching accounts without a backend `seedUser` (e.g., Firebase sign-in), `setProfile()` was not cleared before `fetchBackendProfile()`, leaving the previous account's visible profile on screen during loading or on `401`/`503`. |
| AS-2 | **HIGH** | `src/App.tsx` (`hydrateAuthoritativeProfile`, Firebase effect) & `src/utils/profileState.ts` (`buildOfflineCachedProfile`) | Offline fallback synthesized a profile from Firebase `displayName` and `email` when no confirmed backend cache existed, violating the rule that Firebase identity metadata is never a confirmed backend profile. |
| AS-3 | **HIGH** | `src/App.tsx` (`handleSaveAuthoritativeProfile`) | Async `PATCH /api/auth/profile` completions did not check active account generation, active account ID, or returned user identity — a save started under Customer A could overwrite Customer B's UI after an account switch or logout. |
| AS-4 | **HIGH** | `src/utils/authApi.ts` (`request`, `fetchBackendProfile`, `updateCustomerProfile`) | Firebase ID token calls still spread `getIdentityHeaders()`, potentially attaching the previous backend session's `X-Avelon-Expected-User` / `X-Avelon-Expected-Role` headers. Backend-session profile calls did not explicitly pass `expectedAccountId`. |
| AS-5 | **HIGH** | `src/App.tsx` (Firebase auth effect & `handleAuthSuccess`) | Direct `uid_A -> uid_B` Firebase switches did not track `prevFirebaseUidRef` to immediately clear A's visible state and invalidate pending requests; email disagreements between Firebase and `authUser` were silently ignored instead of cleared; `loadVaultDocsFromFirestore` lacked generation/account verification. |
| AS-6 | **MEDIUM** | `src/components/ProfileView.tsx` | Local `editing`, `draft`, `saveError`, `savedNotice`, `photoError`, and `revealedIds` state were not reset when the active account changed, and `handleSave()` did not discard stale completions after an account switch. |
