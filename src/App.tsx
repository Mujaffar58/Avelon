import { lazy, Suspense, useCallback, useEffect, useRef, useState } from 'react';
import { AnimatePresence, motion, MotionConfig } from 'framer-motion';
import {
  BarChart3,
  CreditCard,
  Briefcase,
  ClipboardList,
  GitBranch,
  Globe,
  Grid2x2,
  Home,
  Layers,
  LifeBuoy,
  LogOut,
  ShieldCheck,
  User,
} from 'lucide-react';
import { useFirebase } from './context/FirebaseProvider';
import { useCatalogue } from './context/CatalogueContext';
import { CatalogueService } from './types/catalogue';
import { useLanguage } from './i18n/LanguageContext';
import {
  loadCloudSecurityState,
  loadMyApplicationsFromFirestore,
  loadVaultDocsFromFirestore,
} from './services/firestoreSync';
import {
  ApplicationRecord,
  ApplicationStatus,
  AppScreen,
  AuthUser,
  AutoLockMinutes,
  DevConfig,
  ExpressColorId,
  UserProfile,
  VaultDocument,
} from './types/avelon';
import {
  fetchBackendProfile,
  fetchCurrentSession,
  getSessionScope,
  logoutSession,
  recordAdminAuditEvent,
  registerSessionMismatchHandler,
  setAuthToken,
  setSessionContext,
  updateCustomerProfile,
} from './utils/authApi';
import {
  buildOfflineCachedProfile,
  buildProfileDisplayCache,
  clearAccountProfileStorage,
  DEFAULT_USER_PREFERENCES,
  getPrefsStorageKey,
  getProfileCacheStorageKey,
  hasIdentityMismatch,
  LEGACY_PROFILE_STORAGE_KEY,
  mergeAuthoritativeProfile,
  parsePreferencesCache,
  parseProfileDisplayCache,
  ProfileSyncState,
  shouldApplyHydrationResponse,
  shouldApplySaveResponse,
  UserPreferencesCache,
  validateAvatarUrl,
} from './utils/profileState';
import {
  fetchAdminApplications,
  fetchMyApplications,
  fetchPartnerApplications,
  syncApplicationsToServer,
} from './utils/workflowApi';
import { mergeCanonicalApplications } from './utils/applicationMerge';
import { AdminPortalGate } from './components/AdminPortalGate';
import type { AdminTab } from './components/AdminQueueView';
const AdminQueueView = lazy(() =>
  import('./components/AdminQueueView').then((m) => ({ default: m.AdminQueueView }))
);
import { ApplicationsView } from './components/ApplicationsView';
import { AuthRequiredGate } from './components/AuthRequiredGate';
const ColorStudioView = lazy(() =>
  import('./components/ColorStudioView').then((m) => ({ default: m.ColorStudioView }))
);
const DevPhaseDrawer = import.meta.env.DEV
  ? lazy(() =>
      import('./components/DevPhaseDrawer').then((m) => ({ default: m.DevPhaseDrawer }))
    )
  : null;
import { DockNavItem, FloatingDock } from './components/FloatingDock';
import { HelpCenterView } from './components/HelpCenterView';
import { FirstTimeSecuritySetupModal } from './components/FirstTimeSecuritySetupModal';
import { HomeView } from './components/HomeView';
import { LoginScreen } from './components/LoginScreen';
import { MpinLockOverlay } from './components/MpinLockOverlay';
import { NotificationsCenter } from './components/NotificationsCenter';
import { OfflineIndicator } from './components/OfflineIndicator';
import {
  AVELON_EASE,
  AvelonShimmerLoader,
  AvelonSplash,
  getMotionFactor,
  RoutePulseBar,
} from './components/motion/AvelonMotion';
import { OnboardingScreen } from './components/OnboardingScreen';
const PartnerDeskView = lazy(() =>
  import('./components/PartnerDeskView').then((m) => ({ default: m.PartnerDeskView }))
);
import { PrintableReceiptModal } from './components/PrintableReceiptModal';
import { ProfileView } from './components/ProfileView';
import { ServiceRequestPage } from './components/ServiceRequestPage';
import { ServicesCatalogView } from './components/ServicesCatalogView';

const STORAGE_KEYS = {
  dev: 'avelon_dev_v4',
  vault: 'avelon_vault_v2',
};

const SCREEN_ORDER: Partial<Record<AppScreen, number>> = {
  home: 0,
  services: 1,
  apply: 1.5,
  applications: 2,
  profile: 3,
  help: 3.5,
  admin: 4,
  partner: 5,
  colors: 6,
};

const EMPTY_PROFILE: UserProfile = {
  fullName: '',
  phone: '',
  email: '',
  city: '',
  state: '',
  avatarUrl: '',
  dpdpConsentAccepted: false,
  twoFactorPreview: false,
};

const DEFAULT_DEV_CONFIG: DevConfig = {
  designPreset: 'express', // Final approved architecture
  expressColor: 'crimson', // Final approved Crimson Sovereign palette
  darkMode: false,
  accent: 'civic',
  navStyle: 'topbar',
  cardStyle: 'elevated',
  viewportMode: 'responsive',
  motionPreset: 'crisp',
  role: 'customer',
  showSecurityNotes: true,
  maskSensitiveIds: true,
  skipOnboardingOnReset: false,
};

const ADMIN_DOCK_ITEMS: DockNavItem<AdminTab>[] = [
  { id: 'queue', label: 'Queue', icon: ClipboardList },
  { id: 'catalogue', label: 'Catalogue', icon: Layers },
  { id: 'workflows', label: 'Workflows', icon: GitBranch },
  { id: 'analytics', label: 'Analytics', icon: BarChart3 },
  { id: 'payments', label: 'Payments', icon: CreditCard },
  { id: 'support', label: 'Support', icon: LifeBuoy },
  { id: 'partners', label: 'Partners', icon: Briefcase },
  { id: 'audit', label: 'Audit', icon: ShieldCheck },
];

function detectServiceSlugFromUrl(): string | null {
  try {
    const slug = new URLSearchParams(window.location.search).get('service');
    return slug ? slug.trim().toLowerCase() : null;
  } catch {
    return null;
  }
}

function detectAdminPortalUrl(): boolean {
  try {
    const params = new URLSearchParams(window.location.search);
    if (params.get('portal') === 'admin') return true;
    const hash = window.location.hash.replace(/^#/, '').toLowerCase();
    if (hash === 'admin' || hash === '/admin') return true;
    const path = window.location.pathname.replace(/\/+$/, '').toLowerCase();
    if (path === '/admin') return true;
  } catch {
    // ignore URL parsing errors
  }
  return false;
}

function readStorage<T>(key: string, fallback: T): T {
  try {
    const raw = window.localStorage.getItem(key);
    if (!raw) return fallback;
    return JSON.parse(raw) as T;
  } catch {
    return fallback;
  }
}

const mergeApplications = mergeCanonicalApplications;

export default function App() {
  const { lang, setLang, t } = useLanguage();
  const { firebaseUser, authReady, signOutGoogle } = useFirebase();
  const { activeServices, getCategoryById, getServiceById, getServiceBySlug } = useCatalogue();
  const [devConfig, setDevConfig] = useState<DevConfig>(() => {
    const stored = readStorage<Partial<DevConfig>>(STORAGE_KEYS.dev, DEFAULT_DEV_CONFIG);
    return {
      ...DEFAULT_DEV_CONFIG,
      ...stored,
      role: stored.role === 'partner' ? 'partner' : 'customer',
      designPreset: 'express', // keep approved Bharat Express locked
    };
  });
  const [profile, setProfile] = useState<UserProfile>(EMPTY_PROFILE);
  const [profileSyncState, setProfileSyncState] = useState<ProfileSyncState>('idle');
  const [profileSyncError, setProfileSyncError] = useState<string>('');
  const [vaultDocs, setVaultDocs] = useState<VaultDocument[]>([]);
  const [applications, setApplications] = useState<ApplicationRecord[]>([]);
  const [receiptApp, setReceiptApp] = useState<ApplicationRecord | null>(null);
  const [notifRefresh, setNotifRefresh] = useState(0);
  const profileHydrationSeqRef = useRef(0);
  const accountGenerationRef = useRef(0);
  const activeAccountIdRef = useRef('');
  const prevFirebaseUidRef = useRef('');

  const [isAdminPortal, setIsAdminPortal] = useState<boolean>(() => detectAdminPortalUrl());
  const [adminTab, setAdminTab] = useState<AdminTab>('queue');

  const [screen, setScreen] = useState<AppScreen>(() => {
    if (detectAdminPortalUrl()) return 'admin';
    if (detectServiceSlugFromUrl()) return 'apply';
    try {
      const param = new URLSearchParams(window.location.search).get('screen');
      if (
        param === 'services' ||
        param === 'applications' ||
        param === 'profile' ||
        param === 'onboarding' ||
        param === 'login'
      ) {
        return param;
      }
    } catch {
      // ignore query parsing errors
    }
    return 'home';
  });
  const [navDirection, setNavDirection] = useState<number>(1);
  const [selectedServiceId, setSelectedServiceId] = useState<string>(() => {
    const slug = detectServiceSlugFromUrl();
    if (slug) {
      const match = getServiceBySlug(slug);
      if (match) return match.id;
    }
    return activeServices[0]?.id || 'pan_card';
  });
  const selectedService: CatalogueService | undefined =
    getServiceById(selectedServiceId) || activeServices[0];
  const [serviceSearchSeed, setServiceSearchSeed] = useState('');
  const [devOpen, setDevOpen] = useState(false);
  const [showSplash, setShowSplash] = useState(true);
  const [previewLoading, setPreviewLoading] = useState(false);
  const [authUser, setAuthUser] = useState<AuthUser | null>(null);
  const [autoLockMinutes, setAutoLockMinutes] = useState<AutoLockMinutes>(5);
  const [isAppLocked, setIsAppLocked] = useState(false);
  const [lockReason, setLockReason] = useState<'idle' | 'reopen'>('idle');
  const [mpinSetupOpen, setMpinSetupOpen] = useState(false);
  const [cloudHasPassword, setCloudHasPassword] = useState(false);
  const [cloudHasMpin, setCloudHasMpin] = useState(false);
  const [cloudSecurityLoadedForUid, setCloudSecurityLoadedForUid] = useState<string>('');
  const [firstTimeSetupOpen, setFirstTimeSetupOpen] = useState(false);
  const [firstTimeSetupMode, setFirstTimeSetupMode] = useState<'onboarding' | 'password-only'>('onboarding');
  const [passwordSkipUid, setPasswordSkipUid] = useState<string>('');
  const [isCloudLocked, setIsCloudLocked] = useState(false);
  const [justCompletedSetupUid, setJustCompletedSetupUid] = useState<string>('');
  const mainScrollRef = useRef<HTMLElement | null>(null);
  const mobileFrameScrollRef = useRef<HTMLDivElement | null>(null);

  const resetScrollToTop = useCallback(() => {
    const run = () => {
      try {
        window.scrollTo(0, 0);
        document.documentElement.scrollTop = 0;
        document.body.scrollTop = 0;
        mainScrollRef.current?.scrollTo({ top: 0, behavior: 'auto' });
        mobileFrameScrollRef.current?.scrollTo({ top: 0, behavior: 'auto' });
      } catch {
        // ignore scroll errors
      }
    };
    run();
    window.requestAnimationFrame(run);
  }, []);

  const performNavigate = useCallback(
    (next: AppScreen) => {
      setNavDirection((_) => {
        const curRank = SCREEN_ORDER[screen] ?? 0;
        const nextRank = SCREEN_ORDER[next] ?? 0;
        return nextRank >= curRank ? 1 : -1;
      });
      setScreen(next);
      if (next === 'home') {
        setServiceSearchSeed('');
      }
      if (next !== 'apply') {
        try {
          const url = new URL(window.location.href);
          if (url.searchParams.has('service')) {
            url.searchParams.delete('service');
            window.history.replaceState({}, '', url.pathname + url.search + url.hash);
          }
        } catch {
          // ignore history errors
        }
      }
      resetScrollToTop();
    },
    [screen, resetScrollToTop]
  );

  const navigateTo = useCallback(
    (next: AppScreen) => {
      performNavigate(next);
    },
    [performNavigate]
  );

  const handleSplashComplete = useCallback(() => {
    setShowSplash(false);
  }, []);

  const handlePreviewLoading = useCallback(() => {
    setPreviewLoading(true);
    window.setTimeout(() => setPreviewLoading(false), 1650);
  }, []);

  useEffect(() => {
    resetScrollToTop();
  }, [screen, adminTab, selectedServiceId, isAdminPortal, resetScrollToTop]);

  // Sync approved Bharat Express color theme, dark mode, and motion tokens to <html>
  useEffect(() => {
    const root = document.documentElement;
    if (devConfig.darkMode) {
      root.classList.add('dark');
    } else {
      root.classList.remove('dark');
    }
    root.setAttribute('data-design', 'express');
    root.setAttribute('data-color', devConfig.expressColor);
    root.setAttribute('data-motion', devConfig.motionPreset);
    const duration =
      devConfig.motionPreset === 'smooth'
        ? '320ms'
        : devConfig.motionPreset === 'reduced'
          ? '0.01ms'
          : '180ms';
    root.style.setProperty('--avelon-motion-duration', duration);
  }, [devConfig.expressColor, devConfig.darkMode, devConfig.motionPreset]);

  useEffect(() => {
    try {
      // Never persist 'admin' role into shared localStorage so browser tabs & installed PWA stay isolated
      const safeToStore: DevConfig = {
        ...devConfig,
        role: devConfig.role === 'partner' ? 'partner' : 'customer',
      };
      window.localStorage.setItem(STORAGE_KEYS.dev, JSON.stringify(safeToStore));
    } catch {
      // ignore storage errors
    }
  }, [devConfig]);

  // Clean up legacy unscoped demo keys so stale fake customer info never persists
  useEffect(() => {
    clearAccountProfileStorage(typeof window !== 'undefined' ? window.localStorage : null);
    try {
      window.localStorage.removeItem(STORAGE_KEYS.vault);
    } catch {
      // ignore storage errors
    }
  }, []);

  const hasServerAdminSession = authUser?.role === 'admin';
  const isAuthenticatedAdmin = Boolean(hasServerAdminSession);
  const isAdminConsole = isAdminPortal || screen === 'admin';
  const isAuthenticated = isAdminConsole
    ? isAuthenticatedAdmin
    : Boolean(authUser || firebaseUser);
  const activeAccountId = isAdminConsole ? authUser?.id || '' : authUser?.id || firebaseUser?.uid || '';

  const invalidatePendingAccountRequests = useCallback(() => {
    profileHydrationSeqRef.current += 1;
    accountGenerationRef.current += 1;
  }, []);

  const clearVisibleCustomerState = useCallback(() => {
    setProfile(EMPTY_PROFILE);
    setProfileSyncState('idle');
    setProfileSyncError('');
    setVaultDocs([]);
    setApplications([]);
    setReceiptApp(null);
    setIsAppLocked(false);
    setIsCloudLocked(false);
    setMpinSetupOpen(false);
    setFirstTimeSetupOpen(false);
    setCloudHasPassword(false);
    setCloudHasMpin(false);
    setCloudSecurityLoadedForUid('');
    setPasswordSkipUid('');
    setJustCompletedSetupUid('');
  }, []);

  const readAccountPreferences = useCallback((accountId: string): UserPreferencesCache => {
    if (!accountId) return { ...DEFAULT_USER_PREFERENCES };
    try {
      return parsePreferencesCache(window.localStorage.getItem(getPrefsStorageKey(accountId)));
    } catch {
      return { ...DEFAULT_USER_PREFERENCES };
    }
  }, []);

  const writeAccountPreferences = useCallback((accountId: string, prefs: UserPreferencesCache) => {
    if (!accountId || isAdminConsole) return;
    try {
      window.localStorage.setItem(
        getPrefsStorageKey(accountId),
        JSON.stringify({
          avatarUrl: validateAvatarUrl(prefs.avatarUrl),
          twoFactorPreview: Boolean(prefs.twoFactorPreview),
        })
      );
    } catch {
      // ignore storage errors
    }
  }, [isAdminConsole]);

  const readAccountProfileCache = useCallback((accountId: string) => {
    if (!accountId) return null;
    try {
      return parseProfileDisplayCache(
        window.localStorage.getItem(getProfileCacheStorageKey(accountId))
      );
    } catch {
      return null;
    }
  }, []);

  const writeAccountProfileCache = useCallback(
    (accountId: string, user: AuthUser) => {
      if (!accountId || isAdminConsole) return;
      try {
        window.localStorage.setItem(
          getProfileCacheStorageKey(accountId),
          JSON.stringify(buildProfileDisplayCache(user))
        );
        // Remove legacy mixed profile key once migrated to split masked cache
        window.localStorage.removeItem(`${LEGACY_PROFILE_STORAGE_KEY}_${accountId}`);
      } catch {
        // ignore storage errors
      }
    },
    [isAdminConsole]
  );

  /**
   * Single race-safe authoritative backend profile hydration entry point.
   * Used on login, session restoration, Firebase sign-in, and manual retry.
   */
  const hydrateAuthoritativeProfile = useCallback(
    async (options: {
      expectedAccountId: string;
      expectedEmail?: string;
      scopeOverride?: 'customer' | 'partner';
      firebaseIdToken?: string;
      googlePhotoUrl?: string;
      seedUser?: AuthUser;
    }) => {
      const {
        expectedAccountId,
        expectedEmail,
        scopeOverride,
        firebaseIdToken,
        googlePhotoUrl,
        seedUser,
      } = options;
      if (!expectedAccountId || isAdminConsole) return;

      const isSwitchingAccount =
        Boolean(activeAccountIdRef.current) &&
        activeAccountIdRef.current !== expectedAccountId;
      if (isSwitchingAccount) {
        accountGenerationRef.current += 1;
      }
      const seq = ++profileHydrationSeqRef.current;
      const requestGen = accountGenerationRef.current;
      activeAccountIdRef.current = expectedAccountId;

      const prefs = readAccountPreferences(expectedAccountId);

      // Immediately clear previous account's visible profile & errors on account switch or when no confirmed backend seedUser exists
      if (seedUser) {
        const mergedSeed = mergeAuthoritativeProfile(seedUser, prefs, googlePhotoUrl);
        setProfile(mergedSeed.profile);
        setLang(mergedSeed.language);
        writeAccountProfileCache(expectedAccountId, seedUser);
      } else {
        setProfile(EMPTY_PROFILE);
      }
      setProfileSyncState('loading');
      setProfileSyncError('');

      const isFirebaseOnly = Boolean(firebaseIdToken);
      const res = await fetchBackendProfile({
        scopeOverride,
        firebaseIdToken,
        expectedAccountId: isFirebaseOnly ? undefined : expectedAccountId,
      });

      if (
        !shouldApplyHydrationResponse({
          requestSeq: seq,
          latestSeq: profileHydrationSeqRef.current,
          requestGeneration: requestGen,
          currentGeneration: accountGenerationRef.current,
          requestAccountId: expectedAccountId,
          currentAccountId: activeAccountIdRef.current,
          returnedUserId: res.ok ? res.data.user?.id : undefined,
          returnedUserEmail: res.ok ? res.data.user?.email : undefined,
          expectedEmail: expectedEmail ?? seedUser?.email,
          requireExactUserId: !isFirebaseOnly,
        })
      ) {
        return;
      }

      if (res.ok && res.data.user) {
        const serverUser = res.data.user;
        if (serverUser.role === 'admin' || serverUser.role === 'partner_pending') {
          return;
        }
        const merged = mergeAuthoritativeProfile(serverUser, prefs, googlePhotoUrl);
        setAuthUser(serverUser);
        setProfile(merged.profile);
        setLang(merged.language);
        setProfileSyncState('synced');
        setProfileSyncError('');
        writeAccountProfileCache(serverUser.id, serverUser);
        if (expectedAccountId !== serverUser.id) {
          activeAccountIdRef.current = serverUser.id;
          writeAccountProfileCache(expectedAccountId, serverUser);
        }
        return;
      }

      // Network/offline: display ONLY this account's previously confirmed cache — never Firebase displayName/email
      if (!res.ok && res.err.status === 0) {
        const cached = readAccountProfileCache(expectedAccountId);
        const offline = buildOfflineCachedProfile(cached, prefs, {
          expectedEmail: expectedEmail ?? seedUser?.email,
          googlePhotoUrl,
        });
        if (offline.fromCache && offline.profile) {
          setProfile(offline.profile);
          setLang(offline.language);
          setProfileSyncState('offline_cached');
          setProfileSyncError('You appear to be offline. Showing your last confirmed profile.');
        } else {
          if (!seedUser) {
            setProfile(EMPTY_PROFILE);
          }
          setProfileSyncState('error');
          setProfileSyncError('Unable to reach Avelon to load your profile.');
        }
        return;
      }

      if (!res.ok && res.err.status === 401) {
        setProfile(EMPTY_PROFILE);
        setProfileSyncState('error');
        setProfileSyncError('Your session has expired. Please sign in again to refresh your profile.');
        return;
      }

      // 503 or other backend failure: keep confirmed seedUser if already verified, otherwise keep EMPTY_PROFILE
      if (!seedUser) {
        setProfile(EMPTY_PROFILE);
      }
      setProfileSyncState('error');
      setProfileSyncError(
        !res.ok && res.err.error
          ? res.err.error
          : 'Unable to load your profile right now. Please retry.'
      );
    },
    [
      isAdminConsole,
      readAccountPreferences,
      readAccountProfileCache,
      setLang,
      writeAccountProfileCache,
    ]
  );

  // Register automatic cleanup if the server detects a cross-window account/role mismatch (409)
  useEffect(() => {
    registerSessionMismatchHandler(() => {
      invalidatePendingAccountRequests();
      activeAccountIdRef.current = '';
      setAuthToken(null);
      setSessionContext(null);
      setAuthUser(null);
      clearVisibleCustomerState();
      setNotifRefresh((n) => n + 1);
      setScreen(isAdminPortal ? 'admin' : 'login');
    });
    return () => {
      registerSessionMismatchHandler(null);
    };
  }, [isAdminPortal, invalidatePendingAccountRequests, clearVisibleCustomerState]);

  // Restore ONLY this window's role-scoped HttpOnly cookie session
  useEffect(() => {
    if (!authReady) return;
    let cancelled = false;
    const requestedScope = getSessionScope();

    // Admin portal is strictly isolated: check ONLY the admin passkey cookie, never customer/Google
    if (isAdminPortal) {
      void fetchCurrentSession('admin').then((res) => {
        if (cancelled || !res.ok || !res.data.user || res.data.user.role !== 'admin') return;
        setAuthUser(res.data.user);
      });
      return () => {
        cancelled = true;
      };
    }

    // Customer / Partner window: never adopt admin cookie or overwrite an active Google session
    if (firebaseUser && !requestedScope) {
      return;
    }
    const scopeToRestore = requestedScope === 'partner' ? 'partner' : 'customer';
    const restoreGen = accountGenerationRef.current;
    void fetchCurrentSession(scopeToRestore).then((res) => {
      if (cancelled || restoreGen !== accountGenerationRef.current || !res.ok || !res.data.user) {
        return;
      }
      const user = res.data.user;
      if (user.role === 'admin') {
        return;
      }
      if (user.role === 'partner_pending') {
        void logoutSession('partner');
        return;
      }
      if (firebaseUser && hasIdentityMismatch(firebaseUser.email, user.email)) {
        // Never allow Firebase identity and backend session identity to silently disagree
        setSessionContext(null);
        setAuthToken(null);
        setAuthUser(null);
        return;
      }
      const savedVault = readStorage<VaultDocument[]>(
        `${STORAGE_KEYS.vault}_${user.id}`,
        []
      );
      const googlePhotoUrl =
        firebaseUser && !hasIdentityMismatch(firebaseUser.email, user.email)
          ? firebaseUser.photoURL || ''
          : '';
      activeAccountIdRef.current = user.id;
      setSessionContext(user);
      setAuthUser(user);
      setVaultDocs(Array.isArray(savedVault) ? savedVault : []);
      setDevConfig((prev) => ({
        ...prev,
        role: user.role === 'partner' ? 'partner' : 'customer',
      }));
      if (user.hasMpin) {
        setLockReason('reopen');
        setIsAppLocked(true);
      }
      // Hydrate strictly from backend GET /api/auth/profile
      void hydrateAuthoritativeProfile({
        expectedAccountId: user.id,
        expectedEmail: user.email,
        scopeOverride: scopeToRestore,
        googlePhotoUrl,
        seedUser: user,
      });
    });
    return () => {
      cancelled = true;
    };
  }, [authReady, firebaseUser, isAdminPortal, hydrateAuthoritativeProfile]);

  // Hydrate authoritative backend profile & Smart Vault when signed in via Google (never on Admin Console)
  useEffect(() => {
    if (!authReady || isAdminConsole) return;
    const nextFbUid = firebaseUser?.uid || '';
    const prevFbUid = prevFirebaseUidRef.current;
    const fbUidChanged = Boolean(prevFbUid && prevFbUid !== nextFbUid);
    prevFirebaseUidRef.current = nextFbUid;

    if (!firebaseUser) {
      if (fbUidChanged && authUser) {
        // Signed out of Google while backend session belonged to same email/no backend session left
        invalidatePendingAccountRequests();
      }
      if (!authUser) {
        invalidatePendingAccountRequests();
        activeAccountIdRef.current = '';
        clearVisibleCustomerState();
      }
      return;
    }

    const googleEmail = (firebaseUser.email || '').trim().toLowerCase();

    // Detect direct Firebase account switch (uid_A -> uid_B) or Firebase/backend email disagreement
    const mismatchWithAuthUser = Boolean(
      authUser && hasIdentityMismatch(firebaseUser.email, authUser.email)
    );
    if (fbUidChanged || mismatchWithAuthUser) {
      invalidatePendingAccountRequests();
      clearVisibleCustomerState();
      if (mismatchWithAuthUser) {
        setAuthToken(null);
        setSessionContext(null);
        setAuthUser(null);
      }
    }

    const effectiveAuthUser = mismatchWithAuthUser ? null : authUser;
    const expectedAccountId = effectiveAuthUser?.id || firebaseUser.uid;
    // Establish the new account identity synchronously BEFORE starting async profile requests
    if (activeAccountIdRef.current !== expectedAccountId) {
      invalidatePendingAccountRequests();
      clearVisibleCustomerState();
      activeAccountIdRef.current = expectedAccountId;
    }
    const effectGen = accountGenerationRef.current;

    let cancelled = false;
    const savedVault = readStorage<VaultDocument[]>(
      `${STORAGE_KEYS.vault}_${expectedAccountId}`,
      []
    );

    if (!effectiveAuthUser) {
      setVaultDocs(Array.isArray(savedVault) ? savedVault : []);
    }

    void (async () => {
      try {
        const fbToken = effectiveAuthUser ? undefined : await firebaseUser.getIdToken();
        if (
          cancelled ||
          effectGen !== accountGenerationRef.current ||
          activeAccountIdRef.current !== expectedAccountId
        ) {
          return;
        }
        await hydrateAuthoritativeProfile({
          expectedAccountId,
          expectedEmail: effectiveAuthUser?.email || googleEmail,
          scopeOverride: effectiveAuthUser?.role === 'partner' ? 'partner' : 'customer',
          firebaseIdToken: fbToken,
          googlePhotoUrl: firebaseUser.photoURL || '',
          seedUser: effectiveAuthUser || undefined,
        });
      } catch {
        if (
          cancelled ||
          effectGen !== accountGenerationRef.current ||
          activeAccountIdRef.current !== expectedAccountId
        ) {
          return;
        }
        const prefs = readAccountPreferences(expectedAccountId);
        const cached = readAccountProfileCache(expectedAccountId);
        const offline = buildOfflineCachedProfile(cached, prefs, {
          expectedEmail: effectiveAuthUser?.email || googleEmail,
          googlePhotoUrl: firebaseUser.photoURL || '',
        });
        if (offline.fromCache && offline.profile) {
          setProfile(offline.profile);
          setLang(offline.language);
          setProfileSyncState('offline_cached');
          setProfileSyncError('Showing your last confirmed profile while offline.');
        } else {
          setProfile(EMPTY_PROFILE);
          setProfileSyncState('error');
          setProfileSyncError('Unable to reach Avelon to load your profile.');
        }
      }

      try {
        const remoteVault = await loadVaultDocsFromFirestore();
        if (
          !cancelled &&
          effectGen === accountGenerationRef.current &&
          activeAccountIdRef.current === expectedAccountId &&
          Array.isArray(remoteVault) &&
          remoteVault.length > 0
        ) {
          setVaultDocs((prev) => {
            const byId = new Map<string, VaultDocument>();
            for (const item of prev) byId.set(item.id, item);
            for (const item of remoteVault) byId.set(item.id, item);
            return Array.from(byId.values());
          });
        }
      } catch {
        // Keep cached vault docs if offline
      }
    })();

    return () => {
      cancelled = true;
    };
    // Intentionally depend on identity UIDs rather than whole authUser object to prevent re-fetch loops
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [authReady, firebaseUser?.uid, authUser?.id, isAdminConsole]);

  useEffect(() => {
    if (isAdminConsole || !activeAccountId) return;
    try {
      window.localStorage.setItem(`${STORAGE_KEYS.vault}_${activeAccountId}`, JSON.stringify(vaultDocs));
    } catch {
      // ignore storage errors
    }
  }, [isAdminConsole, activeAccountId, vaultDocs]);

  /**
   * Presentation-only preferences update (avatarUrl, twoFactorPreview).
   * Never writes backend-managed fields and never touches Firestore user docs.
   */
  const handleUpdatePreferences = useCallback(
    (patch: Partial<UserPreferencesCache>) => {
      const accountId = activeAccountIdRef.current || activeAccountId;
      const currentPrefs = readAccountPreferences(accountId);
      const nextPrefs: UserPreferencesCache = {
        avatarUrl:
          patch.avatarUrl !== undefined
            ? validateAvatarUrl(patch.avatarUrl)
            : currentPrefs.avatarUrl,
        twoFactorPreview:
          patch.twoFactorPreview !== undefined
            ? Boolean(patch.twoFactorPreview)
            : currentPrefs.twoFactorPreview,
      };
      if (accountId) {
        writeAccountPreferences(accountId, nextPrefs);
      }
      setProfile((prev) => ({
        ...prev,
        avatarUrl: nextPrefs.avatarUrl,
        twoFactorPreview: nextPrefs.twoFactorPreview,
      }));
    },
    [activeAccountId, readAccountPreferences, writeAccountPreferences]
  );

  /**
   * Single authoritative profile save handler routing editable fields exclusively
   * through backend PATCH /api/auth/profile for BOTH backend-session and Firebase-only users.
   * Strictly bound to the account identity and generation active when the save started.
   */
  const handleSaveAuthoritativeProfile = useCallback(
    async (input: {
      fullName: string;
      city: string;
      state: string;
      language: 'en' | 'hi';
    }): Promise<{ ok: boolean; error?: string }> => {
      const requestAccountId = activeAccountIdRef.current || activeAccountId;
      const requestGen = accountGenerationRef.current;
      const isFirebaseOnly = Boolean(!authUser && firebaseUser);
      const expectedEmail = authUser?.email || firebaseUser?.email || '';
      const googlePhotoUrl =
        firebaseUser &&
        (!authUser || !hasIdentityMismatch(firebaseUser.email, authUser.email))
          ? firebaseUser.photoURL || ''
          : '';
      const prefs = readAccountPreferences(requestAccountId);

      if (authUser || firebaseUser) {
        if (authUser && firebaseUser && hasIdentityMismatch(firebaseUser.email, authUser.email)) {
          return {
            ok: false,
            error: 'Signed-in account mismatch detected. Please sign in again before saving.',
          };
        }
        let fbToken: string | undefined;
        if (isFirebaseOnly && firebaseUser) {
          try {
            fbToken = await firebaseUser.getIdToken();
          } catch {
            return {
              ok: false,
              error: 'Unable to verify your sign-in session. Please retry.',
            };
          }
          if (
            requestGen !== accountGenerationRef.current ||
            activeAccountIdRef.current !== requestAccountId
          ) {
            return { ok: false, error: 'Account changed before save started.' };
          }
        }
        const res = await updateCustomerProfile(
          {
            fullName: input.fullName,
            city: input.city,
            state: input.state,
            language: input.language,
          },
          {
            firebaseIdToken: fbToken,
            expectedAccountId: isFirebaseOnly ? undefined : requestAccountId,
            scopeOverride: authUser?.role === 'partner' ? 'partner' : 'customer',
          }
        );

        // Discard stale or cross-account save results completely — never mutate new account's UI
        if (
          !shouldApplySaveResponse({
            requestGeneration: requestGen,
            currentGeneration: accountGenerationRef.current,
            requestAccountId,
            currentAccountId: activeAccountIdRef.current,
            returnedUserId: res.ok ? res.data.user?.id : undefined,
            returnedUserEmail: res.ok ? res.data.user?.email : undefined,
            expectedEmail,
            requireExactUserId: !isFirebaseOnly,
          })
        ) {
          return {
            ok: false,
            error: 'Your active account changed before this save finished. Please review and try again.',
          };
        }

        if (!res.ok) {
          setProfileSyncState('error');
          setProfileSyncError(res.err.error || 'Could not save your profile right now.');
          return {
            ok: false,
            error: res.err.error || 'Could not save your profile right now. Please try again.',
          };
        }
        const confirmedUser = res.data.user;
        const merged = mergeAuthoritativeProfile(confirmedUser, prefs, googlePhotoUrl);
        setAuthUser(confirmedUser);
        setProfile(merged.profile);
        setLang(merged.language);
        setProfileSyncState('synced');
        setProfileSyncError('');
        writeAccountProfileCache(confirmedUser.id, confirmedUser);
        if (requestAccountId && requestAccountId !== confirmedUser.id) {
          writeAccountProfileCache(requestAccountId, confirmedUser);
        }
        return { ok: true };
      }

      // Signed-out local preview only (no account exists)
      setProfile((prev) => ({
        ...prev,
        fullName: input.fullName,
        city: input.city,
        state: input.state,
      }));
      return { ok: true };
    },
    [
      activeAccountId,
      authUser,
      firebaseUser,
      readAccountPreferences,
      setLang,
      writeAccountProfileCache,
    ]
  );

  const handleRetryProfileSync = useCallback(() => {
    const isMismatch = Boolean(
      authUser && firebaseUser && hasIdentityMismatch(firebaseUser.email, authUser.email)
    );
    const accountId = isMismatch ? '' : authUser?.id || firebaseUser?.uid || '';
    if (!accountId || isAdminConsole) return;
    const retryGen = accountGenerationRef.current;
    void (async () => {
      let fbToken: string | undefined;
      if (!authUser && firebaseUser) {
        try {
          fbToken = await firebaseUser.getIdToken();
        } catch {
          if (retryGen === accountGenerationRef.current && activeAccountIdRef.current === accountId) {
            setProfileSyncState('error');
            setProfileSyncError('Unable to refresh your sign-in session. Please sign in again.');
          }
          return;
        }
        if (retryGen !== accountGenerationRef.current || activeAccountIdRef.current !== accountId) {
          return;
        }
      }
      await hydrateAuthoritativeProfile({
        expectedAccountId: accountId,
        expectedEmail: authUser?.email || firebaseUser?.email || '',
        scopeOverride: authUser?.role === 'partner' ? 'partner' : 'customer',
        firebaseIdToken: fbToken,
        googlePhotoUrl: firebaseUser?.photoURL || '',
      });
    })();
  }, [authUser, firebaseUser, isAdminConsole, hydrateAuthoritativeProfile]);

  const refreshApplications = useCallback(
    async (userOverride?: AuthUser | null) => {
      const activeUser = userOverride === undefined ? authUser : userOverride;
      let serverApps: ApplicationRecord[] = [];
      let firestoreApps: ApplicationRecord[] = [];

      if (activeUser) {
        if (activeUser.role === 'admin') {
          const res = await fetchAdminApplications();
          if (res.ok) serverApps = res.data.applications;
        } else if (activeUser.role === 'partner') {
          const res = await fetchPartnerApplications();
          if (res.ok) serverApps = res.data.applications;
        } else {
          const res = await fetchMyApplications();
          if (res.ok) serverApps = res.data.applications;
        }
      }

      if (firebaseUser && !isAdminConsole) {
        try {
          firestoreApps = await loadMyApplicationsFromFirestore();
        } catch {
          // Offline / rules fallback keeps serverApps
        }
        try {
          const fbToken = await firebaseUser.getIdToken();
          if (firestoreApps.length > 0) {
            const syncRes = await syncApplicationsToServer(firestoreApps, {
              firebaseIdToken: fbToken,
            });
            if (syncRes.ok) {
              serverApps = syncRes.data.applications;
            }
          } else if (!activeUser) {
            const mineRes = await fetchMyApplications({ firebaseIdToken: fbToken });
            if (mineRes.ok) {
              serverApps = mineRes.data.applications;
            }
          }
        } catch {
          // Non-blocking: customer still sees durable Firestore records offline
        }
      }

      if (activeUser || (firebaseUser && !isAdminConsole)) {
        setApplications(mergeApplications(serverApps, firestoreApps));
        setNotifRefresh((n) => n + 1);
        return;
      }

      // Never fetch or display fake/preview customer applications when not authenticated
      setApplications([]);
      setNotifRefresh((n) => n + 1);
    },
    [authUser, firebaseUser, isAdminConsole]
  );

  useEffect(() => {
    void refreshApplications();
  }, [refreshApplications]);

  const isAuthOrOnboarding = screen === 'onboarding' || screen === 'login';
  const hasAnyMpin = Boolean(authUser?.hasMpin || (!authUser && firebaseUser && cloudHasMpin));
  const isAnyLocked = Boolean(
    (authUser && isAppLocked) || (!authUser && firebaseUser && isCloudLocked)
  );

  // Hydrate cloud Password & MPIN security status for Google / Firebase Auth customers
  useEffect(() => {
    if (!authReady || !firebaseUser || isAdminConsole) return;
    const googleEmail = (firebaseUser.email || '').trim().toLowerCase();
    if (authUser && authUser.email.trim().toLowerCase() !== googleEmail) {
      return;
    }
    if (cloudSecurityLoadedForUid === firebaseUser.uid) {
      return;
    }

    let cancelled = false;
    void (async () => {
      try {
        const state = await loadCloudSecurityState();
        if (cancelled) return;
        setCloudHasPassword(state.hasPassword);
        setCloudHasMpin(state.hasMpin);
        setCloudSecurityLoadedForUid(firebaseUser.uid);

        if (!authUser) {
          if (!state.hasMpin) {
            setFirstTimeSetupMode('onboarding');
            setFirstTimeSetupOpen(true);
            setIsCloudLocked(false);
          } else if (!state.hasPassword && passwordSkipUid !== firebaseUser.uid) {
            setFirstTimeSetupMode('onboarding');
            setFirstTimeSetupOpen(true);
            setIsCloudLocked(false);
          } else if (state.hasMpin && justCompletedSetupUid !== firebaseUser.uid) {
            setLockReason('reopen');
            setIsCloudLocked(true);
          }
        }
      } catch {
        if (!cancelled) {
          setCloudSecurityLoadedForUid(firebaseUser.uid);
        }
      }
    })();

    return () => {
      cancelled = true;
    };
  }, [
    authReady,
    firebaseUser,
    authUser,
    isAdminConsole,
    cloudSecurityLoadedForUid,
    passwordSkipUid,
    justCompletedSetupUid,
  ]);

  // Inactivity auto-lock timer for authenticated users with an MPIN configured
  useEffect(() => {
    if (
      !hasAnyMpin ||
      autoLockMinutes <= 0 ||
      isAnyLocked ||
      isAuthOrOnboarding ||
      firstTimeSetupOpen ||
      isAdminConsole
    ) {
      return;
    }
    const timeoutMs = autoLockMinutes * 60 * 1000;
    let timerId = window.setTimeout(() => {
      setLockReason('idle');
      if (authUser) {
        setIsAppLocked(true);
      } else {
        setIsCloudLocked(true);
      }
    }, timeoutMs);

    const resetTimer = () => {
      window.clearTimeout(timerId);
      timerId = window.setTimeout(() => {
        setLockReason('idle');
        if (authUser) {
          setIsAppLocked(true);
        } else {
          setIsCloudLocked(true);
        }
      }, timeoutMs);
    };

    const events: (keyof WindowEventMap)[] = [
      'mousemove',
      'keydown',
      'touchstart',
      'click',
      'scroll',
    ];
    events.forEach((evt) => window.addEventListener(evt, resetTimer, { passive: true }));

    return () => {
      window.clearTimeout(timerId);
      events.forEach((evt) => window.removeEventListener(evt, resetTimer));
    };
  }, [
    hasAnyMpin,
    authUser,
    autoLockMinutes,
    isAnyLocked,
    isAuthOrOnboarding,
    firstTimeSetupOpen,
    isAdminConsole,
  ]);

  const updateDevConfig = (patch: Partial<DevConfig>) => {
    setDevConfig((prev) => ({ ...prev, ...patch, designPreset: 'express' }));
  };

  const handleSelectColor = (colorId: ExpressColorId) => {
    updateDevConfig({ expressColor: colorId });
  };

  const handleAuthSuccess = (user: AuthUser) => {
    const prevAccountId = activeAccountIdRef.current || authUser?.id || '';
    const switchingAccounts = Boolean(prevAccountId && prevAccountId !== user.id);

    // Immediately invalidate all pending hydration & save requests from any previous account
    invalidatePendingAccountRequests();

    if (user.role === 'admin') {
      // Admin session stays strictly in-memory / admin cookie and never touches customer localStorage
      activeAccountIdRef.current = '';
      clearVisibleCustomerState();
      setSessionContext(user);
      setAuthUser(user);
      setIsAdminPortal(true);
      setAdminTab('queue');
      navigateTo('admin');
      void refreshApplications(user);
      return;
    }

    // Never allow a previous Firebase account to silently disagree with the newly signed-in backend account
    const googleMatchesUser = Boolean(
      firebaseUser && !hasIdentityMismatch(firebaseUser.email, user.email)
    );
    if (firebaseUser && !googleMatchesUser) {
      void signOutGoogle();
      prevFirebaseUidRef.current = '';
    }

    // Immediately clear previous account's visible profile, errors, vault, applications, and security flags
    if (switchingAccounts) {
      clearVisibleCustomerState();
    }

    // Establish the new account identity synchronously BEFORE starting its profile request
    activeAccountIdRef.current = user.id;
    setSessionContext(user);
    setAuthUser(user);
    setIsAppLocked(false);
    setMpinSetupOpen(false);

    const savedVault = readStorage<VaultDocument[]>(
      `${STORAGE_KEYS.vault}_${user.id}`,
      []
    );
    setVaultDocs(Array.isArray(savedVault) ? savedVault : []);
    const mappedRole = user.role === 'partner' ? 'partner' : 'customer';
    updateDevConfig({ role: mappedRole });
    if (user.role === 'partner') {
      setIsAdminPortal(false);
      navigateTo('partner');
    } else {
      setIsAdminPortal(false);
      navigateTo('home');
    }
    // Always hydrate authoritative profile from backend GET /api/auth/profile
    void hydrateAuthoritativeProfile({
      expectedAccountId: user.id,
      expectedEmail: user.email,
      scopeOverride: mappedRole,
      googlePhotoUrl: googleMatchesUser ? firebaseUser?.photoURL || '' : '',
      seedUser: user,
    });
    void refreshApplications(user);
  };

  const handleExitAdminPortal = () => {
    setIsAdminPortal(false);
    try {
      const url = new URL(window.location.href);
      url.searchParams.delete('portal');
      if (url.hash.toLowerCase().includes('admin')) url.hash = '';
      if (url.pathname.replace(/\/+$/, '').toLowerCase() === '/admin') url.pathname = '/';
      window.history.replaceState({}, '', `${url.pathname}${url.search}${url.hash}`);
    } catch {
      // ignore history API errors
    }
    navigateTo('home');
  };

  const handleOpenAdminPortal = () => {
    setDevOpen(false);
    setIsAdminPortal(true);
    setAdminTab('queue');
    try {
      const url = new URL(window.location.href);
      url.searchParams.set('portal', 'admin');
      url.searchParams.delete('service');
      window.history.replaceState({}, '', `${url.pathname}${url.search}${url.hash}`);
    } catch {
      // ignore history API errors
    }
    setScreen('admin');
    resetScrollToTop();
  };

  const handleSignOut = () => {
    if (isAdminConsole) {
      // Strictly clear ONLY the Admin passkey session — never touch customer Google auth or cached profiles!
      void logoutSession('admin');
      setAuthUser(null);
      setApplications([]);
      setReceiptApp(null);
      setAdminTab('queue');
      setScreen('admin');
      setNotifRefresh((n) => n + 1);
      return;
    }

    // Immediately invalidate all pending hydration & save requests BEFORE any async work
    const prevAuthId = authUser?.id;
    const prevFbId = firebaseUser?.uid;
    invalidatePendingAccountRequests();
    activeAccountIdRef.current = '';
    prevFirebaseUidRef.current = '';

    const scopeToClear =
      authUser?.role === 'partner'
        ? 'partner'
        : authUser
          ? 'customer'
          : undefined;
    if (scopeToClear) {
      void logoutSession(scopeToClear);
    } else {
      setAuthToken(null);
      setSessionContext(null);
    }
    void signOutGoogle();
    const storage = typeof window !== 'undefined' ? window.localStorage : null;
    clearAccountProfileStorage(storage, prevAuthId);
    if (prevFbId && prevFbId !== prevAuthId) {
      clearAccountProfileStorage(storage, prevFbId);
    }
    try {
      window.localStorage.removeItem(STORAGE_KEYS.vault);
      if (prevAuthId) window.localStorage.removeItem(`${STORAGE_KEYS.vault}_${prevAuthId}`);
      if (prevFbId && prevFbId !== prevAuthId) {
        window.localStorage.removeItem(`${STORAGE_KEYS.vault}_${prevFbId}`);
      }
    } catch {
      // ignore storage errors
    }
    setAuthUser(null);
    clearVisibleCustomerState();
    setNotifRefresh((n) => n + 1);
    navigateTo('login');
  };

  const handleLockNow = () => {
    if (!authUser && !firebaseUser) {
      navigateTo('login');
      return;
    }
    if (authUser) {
      if (authUser.hasMpin) {
        setLockReason('idle');
        setIsAppLocked(true);
      } else {
        setMpinSetupOpen(true);
      }
      return;
    }
    if (cloudHasMpin) {
      setLockReason('idle');
      setIsCloudLocked(true);
    } else {
      setMpinSetupOpen(true);
    }
  };

  const handleSelectService = (service: CatalogueService) => {
    setSelectedServiceId(service.id);
    try {
      const url = new URL(window.location.href);
      url.searchParams.set('service', service.slug);
      window.history.replaceState({}, '', url.pathname + url.search + url.hash);
    } catch {
      // ignore history errors
    }
    navigateTo('apply');
    resetScrollToTop();
  };

  const handleBrowseAllServices = (seed?: string) => {
    setServiceSearchSeed(seed ?? '');
    navigateTo('services');
    resetScrollToTop();
  };

  const handleSubmitApplication = (record: ApplicationRecord) => {
    setApplications((prev) => [record, ...prev.filter((a) => a.id !== record.id)]);
    setNotifRefresh((n) => n + 1);
  };

  const handleApplicationUpdated = (updated: ApplicationRecord) => {
    setApplications((prev) =>
      prev.map((a) => (a.id === updated.id ? updated : a))
    );
    setNotifRefresh((n) => n + 1);
  };

  const handleAssignPartner = (
    appId: string,
    partnerName: string,
    partnerType: string
  ) => {
    setApplications((prev) =>
      prev.map((app) =>
        app.id === appId
          ? {
              ...app,
              assignedTo: partnerName,
              assignedTeamType: partnerType,
              status: app.status === 'Submitted' ? 'Assigned' : app.status,
              updatedAt: 'Today',
            }
          : app
      )
    );
    if (hasServerAdminSession) {
      void recordAdminAuditEvent('app_assigned', `${appId} -> ${partnerName}`);
    }
    setNotifRefresh((n) => n + 1);
  };

  const handleUpdateStatus = (appId: string, status: ApplicationStatus) => {
    setApplications((prev) =>
      prev.map((app) =>
        app.id === appId ? { ...app, status, updatedAt: 'Today' } : app
      )
    );
    if (hasServerAdminSession) {
      void recordAdminAuditEvent('status_updated', `${appId} -> ${status}`);
    }
    setNotifRefresh((n) => n + 1);
  };

  const handleResetSandbox = () => {
    handleSignOut();
    setDevConfig(DEFAULT_DEV_CONFIG);
  };

  const isMobilePreview = devConfig.viewportMode === 'mobile-preview';

  const customerNavItems: DockNavItem<AppScreen>[] = [
    { id: 'home', label: t.navHome, icon: Home },
    { id: 'services', label: t.navServices, icon: Grid2x2 },
    { id: 'applications', label: t.navApplications, icon: ClipboardList },
    { id: 'profile', label: t.navProfile, icon: User },
  ];

  const renderMainContent = () => {
    switch (screen) {
      case 'colors':
        return (
          <Suspense fallback={<AvelonShimmerLoader />}>
            <ColorStudioView
              activeColor={devConfig.expressColor}
              onSelectColor={handleSelectColor}
              onPreviewHome={() => navigateTo('home')}
              onToggleMobileFrame={() =>
                updateDevConfig({
                  viewportMode:
                    devConfig.viewportMode === 'mobile-preview'
                      ? 'responsive'
                      : 'mobile-preview',
                })
              }
            />
          </Suspense>
        );
      case 'onboarding':
        return (
          <OnboardingScreen
            isMobilePreview={isMobilePreview}
            onComplete={() => navigateTo('login')}
            onSkipToHome={() => navigateTo('home')}
          />
        );
      case 'login':
        return (
          <LoginScreen
            isMobilePreview={isMobilePreview}
            initialRole={devConfig.role === 'partner' ? 'partner' : 'customer'}
            onAuthSuccess={handleAuthSuccess}
            onGoogleAuthSuccess={() => {
              // Strictly isolate this window to the Google account without overwriting other tabs' role cookies
              setAuthToken(null);
              setSessionContext(null);
              setAuthUser(null);
              setIsAppLocked(false);
              setIsCloudLocked(false);
              setCloudSecurityLoadedForUid('');
              setJustCompletedSetupUid('');
              setMpinSetupOpen(false);
              setApplications([]);
              setReceiptApp(null);
              setIsAdminPortal(false);
              navigateTo('home');
            }}
            onPreviewEnter={() => {
              navigateTo('services');
            }}
            onBackToOnboarding={() => navigateTo('onboarding')}
          />
        );
      case 'home':
        return (
          <HomeView
            profile={profile}
            applications={isAuthenticated ? applications : []}
            vaultCount={isAuthenticated ? vaultDocs.length : 0}
            isSignedIn={isAuthenticated}
            cardStyle={devConfig.cardStyle}
            designPreset="express"
            isMobilePreview={isMobilePreview}
            showSecurityNotes={devConfig.showSecurityNotes}
            onSelectService={handleSelectService}
            onBrowseAllServices={handleBrowseAllServices}
            onOpenApplications={() => navigateTo(isAuthenticated ? 'applications' : 'login')}
            onOpenProfile={() => navigateTo(isAuthenticated ? 'profile' : 'login')}
            onOpenHelp={() => navigateTo('help')}
            onOpenLogin={() => navigateTo('login')}
          />
        );
      case 'services':
        return (
          <ServicesCatalogView
            initialQuery={serviceSearchSeed}
            cardStyle={devConfig.cardStyle}
            designPreset="express"
            isMobilePreview={isMobilePreview}
            onSelectService={handleSelectService}
            onClearSearch={() => setServiceSearchSeed('')}
          />
        );
      case 'apply':
        if (!selectedService) {
          return (
            <ServicesCatalogView
              initialQuery={serviceSearchSeed}
              cardStyle={devConfig.cardStyle}
              designPreset="express"
              isMobilePreview={isMobilePreview}
              onSelectService={handleSelectService}
              onClearSearch={() => setServiceSearchSeed('')}
            />
          );
        }
        if (!isAuthenticated) {
          return (
            <AuthRequiredGate
              title={`Sign in to request ${selectedService.shortName}`}
              description="For your privacy and secure request tracking, please sign in or create an account before submitting your request."
              cardStyle={devConfig.cardStyle}
              onSignIn={() => navigateTo('login')}
              onBrowseServices={() => navigateTo('services')}
            />
          );
        }
        return (
          <ServiceRequestPage
            key={selectedService.id}
            service={selectedService}
            category={getCategoryById(selectedService.categoryId)}
            profile={profile}
            vaultDocs={vaultDocs}
            cardStyle={devConfig.cardStyle}
            isMobilePreview={isMobilePreview}
            onBack={() => navigateTo('services')}
            onSubmitted={handleSubmitApplication}
            onViewRequests={() => navigateTo('applications')}
            onOpenReceipt={(rec) => setReceiptApp(rec)}
          />
        );
      case 'applications':
        if (!isAuthenticated) {
          return (
            <AuthRequiredGate
              title="Sign in to view your applications"
              description="Your submitted requests, live tracking timeline, messages, and receipts are private and visible only after signing in."
              cardStyle={devConfig.cardStyle}
              onSignIn={() => navigateTo('login')}
              onBrowseServices={() => navigateTo('services')}
            />
          );
        }
        return (
          <ApplicationsView
            applications={applications}
            vaultDocs={vaultDocs}
            cardStyle={devConfig.cardStyle}
            isSignedIn={isAuthenticated}
            onStartNewService={() => navigateTo('services')}
            onOpenReceipt={(rec) => setReceiptApp(rec)}
            onApplicationUpdated={handleApplicationUpdated}
            onOpenLogin={() => navigateTo('login')}
          />
        );
      case 'profile':
        if (!isAuthenticated) {
          return (
            <div className="space-y-4">
              <AuthRequiredGate
                title="Sign in to access your profile"
                description="Manage your account details, Smart Document Vault, security MPIN, and privacy controls securely after signing in."
                cardStyle={devConfig.cardStyle}
                onSignIn={() => navigateTo('login')}
                onBrowseServices={() => navigateTo('services')}
              />
              <section
                className={`max-w-lg mx-auto avelon-surface border avelon-border rounded-2xl p-5 space-y-4 ${
                  devConfig.cardStyle === 'elevated' ? 'shadow-sm' : ''
                }`}
              >
                <div className="flex items-center justify-between gap-4">
                  <div>
                    <p className="text-sm font-medium text-slate-900 dark:text-white flex items-center gap-1.5">
                      <Globe className="w-4 h-4 text-slate-400" />
                      {t.languageLabel}
                    </p>
                    <p className="text-xs text-slate-500 dark:text-slate-400">
                      {t.languageSublabel}
                    </p>
                  </div>
                  <div className="inline-flex items-center p-0.5 rounded-full border avelon-border shrink-0">
                    {(['en', 'hi'] as const).map((code) => (
                      <button
                        key={code}
                        type="button"
                        onClick={() => setLang(code)}
                        className={`min-h-[30px] px-3 rounded-full text-xs font-semibold cursor-pointer transition-colors ${
                          lang === code
                            ? 'bg-accent text-white'
                            : 'text-slate-600 dark:text-slate-300'
                        }`}
                      >
                        {code === 'en' ? 'EN' : 'हिंदी'}
                      </button>
                    ))}
                  </div>
                </div>
                <div className="pt-3 border-t avelon-border">
                  <button
                    type="button"
                    onClick={() => navigateTo('help')}
                    className="w-full min-h-[42px] px-4 rounded-xl bg-accent-soft text-accent text-xs font-semibold inline-flex items-center justify-center gap-1.5 cursor-pointer"
                  >
                    <LifeBuoy className="w-4 h-4" />
                    {t.helpTitle}
                  </button>
                </div>
              </section>
            </div>
          );
        }
        return (
          <ProfileView
            profile={profile}
            vaultDocs={vaultDocs}
            applications={applications}
            devConfig={devConfig}
            authUser={authUser}
            googlePhotoUrl={
              firebaseUser &&
              (!authUser ||
                (firebaseUser.email || '').trim().toLowerCase() ===
                  authUser.email.trim().toLowerCase())
                ? firebaseUser.photoURL || ''
                : ''
            }
            autoLockMinutes={autoLockMinutes}
            isGoogleUser={Boolean(firebaseUser)}
            cloudHasPassword={cloudHasPassword}
            cloudHasMpin={cloudHasMpin}
            cardStyle={devConfig.cardStyle}
            designPreset="express"
            onSaveProfile={handleSaveAuthoritativeProfile}
            onUpdatePreferences={handleUpdatePreferences}
            profileSyncState={profileSyncState}
            profileSyncError={profileSyncError}
            onRetryProfileSync={handleRetryProfileSync}
            onUpdateVaultDocs={setVaultDocs}
            onUpdateDevConfig={updateDevConfig}
            onChangeAutoLock={setAutoLockMinutes}
            onOpenMpinSetup={() => setMpinSetupOpen(true)}
            onOpenPasswordSetup={() => {
              setFirstTimeSetupMode('password-only');
              setFirstTimeSetupOpen(true);
            }}
            onLockNow={handleLockNow}
            onOpenLogin={() => navigateTo('login')}
            onUpdateAuthUser={setAuthUser}
            onReplayOnboarding={() => navigateTo('onboarding')}
            onOpenHelp={() => navigateTo('help')}
            onSignOut={handleSignOut}
          />
        );
      case 'help':
        return (
          <HelpCenterView
            applications={isAuthenticated ? applications : []}
            isSignedIn={isAuthenticated}
            cardStyle={devConfig.cardStyle}
            onOpenLogin={() => navigateTo('login')}
          />
        );
      case 'partner':
        if (authUser?.role !== 'partner' && !isAuthenticatedAdmin) {
          return (
            <AuthRequiredGate
              title="Partner Sign-In Required"
              description="Sign in with an approved Partner account to view assigned applications, update case statuses, and track payout ledgers."
              cardStyle={devConfig.cardStyle}
              primaryLabel="Partner Sign In"
              onSignIn={() => {
                updateDevConfig({ role: 'partner' });
                navigateTo('login');
              }}
              onBrowseServices={() => navigateTo('services')}
            />
          );
        }
        return (
          <Suspense fallback={<AvelonShimmerLoader />}>
            <PartnerDeskView
              applications={applications}
              cardStyle={devConfig.cardStyle}
              isAuthenticatedPartner
              onUpdateStatus={handleUpdateStatus}
              onOpenReceipt={(rec) => setReceiptApp(rec)}
              onOpenLogin={() => {
                updateDevConfig({ role: 'partner' });
                navigateTo('login');
              }}
              onRefreshParent={() => void refreshApplications()}
            />
          </Suspense>
        );
      default:
        return null;
    }
  };

  const motionFactor = getMotionFactor(devConfig.motionPreset);
  const pageTransitionDuration = motionFactor === 0 ? 0.01 : 0.28 * motionFactor;

  const pageTransitionKey = isAdminConsole
    ? `admin-${adminTab}`
    : previewLoading
      ? 'shimmer-loading'
      : screen === 'apply'
        ? `apply-${selectedService?.id || 'none'}`
        : screen;

  const renderedPage = (
    <AnimatePresence mode="wait" custom={navDirection}>
      <motion.div
        key={pageTransitionKey}
        custom={navDirection}
        initial={{
          opacity: 0,
          x: motionFactor === 0 ? 0 : navDirection * 22,
          y: motionFactor === 0 ? 0 : 4,
          scale: motionFactor === 0 ? 1 : 0.99,
        }}
        animate={{
          opacity: 1,
          x: 0,
          y: 0,
          scale: 1,
        }}
        exit={{
          opacity: 0,
          x: motionFactor === 0 ? 0 : navDirection * -16,
          scale: motionFactor === 0 ? 1 : 0.992,
        }}
        transition={{
          duration: pageTransitionDuration,
          ease: AVELON_EASE,
        }}
      >
        {previewLoading ? <AvelonShimmerLoader /> : renderMainContent()}
      </motion.div>
    </AnimatePresence>
  );

  const adminContent = (
    <AnimatePresence mode="wait">
      <motion.div
        key={`admin-view-${adminTab}`}
        initial={{ opacity: 0, y: 8 }}
        animate={{ opacity: 1, y: 0 }}
        exit={{ opacity: 0, y: -6 }}
        transition={{ duration: pageTransitionDuration, ease: AVELON_EASE }}
      >
        <Suspense fallback={<AvelonShimmerLoader />}>
          <AdminQueueView
            applications={applications}
            cardStyle={devConfig.cardStyle}
            isAuthenticatedAdmin
            isFirebaseAdmin={false}
            hasServerAdminSession={hasServerAdminSession}
            activeTab={adminTab}
            onTabChange={setAdminTab}
            onAssignPartner={handleAssignPartner}
            onUpdateStatus={handleUpdateStatus}
            onOpenAdminLogin={handleSignOut}
            onOpenReceipt={(rec) => setReceiptApp(rec)}
            onRefreshParent={() => void refreshApplications()}
          />
        </Suspense>
      </motion.div>
    </AnimatePresence>
  );

  /* Dedicated Isolated Admin Shell OR Customer/Partner Shell */
  const appShell = isAdminConsole ? (
    !isAuthenticatedAdmin ? (
      <div className={isMobilePreview ? 'min-h-full flex flex-col' : 'min-h-screen flex flex-col'}>
        <AdminPortalGate
          onServerAdminSuccess={(user) => {
            handleAuthSuccess(user);
          }}
          onExitPortal={handleExitAdminPortal}
        />
      </div>
    ) : isMobilePreview ? (
      <div className="relative h-full flex flex-col avelon-canvas text-slate-900 dark:text-slate-100">
        <header className="relative sticky top-0 z-30 h-14 px-3.5 avelon-canvas/95 backdrop-blur-md border-b avelon-border flex items-center justify-between gap-2 shrink-0">
          <button
            type="button"
            onClick={() => setAdminTab('queue')}
            className="font-display text-sm font-extrabold tracking-tight text-slate-900 dark:text-white whitespace-nowrap shrink-0 cursor-pointer inline-flex items-center gap-2 min-w-0"
          >
            <img
              src="/pwa-192x192.png"
              alt="Avelon Admin logo"
              className="w-8 h-8 rounded-[9px] shrink-0 shadow-sm object-cover"
            />
            <span className="truncate">Avelon Admin</span>
          </button>
          <button
            type="button"
            onClick={handleSignOut}
            className="min-h-[34px] px-3 rounded-full border avelon-border text-xs font-semibold text-slate-700 dark:text-slate-200 inline-flex items-center gap-1.5 cursor-pointer shrink-0"
          >
            <LogOut className="w-3.5 h-3.5" />
            <span>Sign Out</span>
          </button>
          <RoutePulseBar pulseKey={pageTransitionKey} />
        </header>

        <main ref={mainScrollRef} className="flex-1 overflow-y-auto overflow-x-hidden px-4 pt-4 pb-24">
          {adminContent}
        </main>

        <FloatingDock<AdminTab>
          items={ADMIN_DOCK_ITEMS}
          activeScreen={adminTab}
          onSelect={setAdminTab}
          variant="frame"
          layoutGroup="avelon-admin-dock"
          ariaLabel="Admin console navigation"
        />
      </div>
    ) : (
      <div className="min-h-screen avelon-canvas text-slate-900 dark:text-slate-100 flex flex-col">
        <header className="relative sticky top-0 z-30 avelon-canvas/95 backdrop-blur-md border-b avelon-border">
          <div className="max-w-6xl mx-auto px-3 sm:px-6 h-15 flex items-center justify-between gap-3">
            <button
              type="button"
              onClick={() => setAdminTab('queue')}
              className="font-display text-base sm:text-lg font-extrabold tracking-tight text-slate-900 dark:text-white whitespace-nowrap shrink-0 cursor-pointer inline-flex items-center gap-2.5 min-w-0"
            >
              <img
                src="/pwa-192x192.png"
                alt="Avelon Admin logo"
                className="w-8 h-8 sm:w-9 sm:h-9 rounded-[10px] shrink-0 shadow-sm object-cover"
              />
              <span className="truncate">Avelon Admin</span>
              <span className="hidden sm:inline-flex items-center gap-1 px-2.5 py-0.5 rounded-full bg-accent-soft text-accent text-[10px] font-bold uppercase tracking-wider">
                <ShieldCheck className="w-3 h-3" />
                Operations
              </span>
            </button>
            <button
              type="button"
              onClick={handleSignOut}
              className="min-h-[38px] px-3.5 rounded-full border avelon-border hover:border-accent text-xs font-semibold text-slate-700 dark:text-slate-200 inline-flex items-center gap-1.5 cursor-pointer shrink-0 transition-colors"
            >
              <LogOut className="w-3.5 h-3.5" />
              <span>Sign Out</span>
            </button>
          </div>
          <RoutePulseBar pulseKey={pageTransitionKey} />
        </header>

        <main ref={mainScrollRef} className="flex-1 w-full max-w-6xl mx-auto px-4 sm:px-6 py-5 sm:py-7 pb-28 overflow-x-clip">
          {adminContent}
        </main>

        <FloatingDock<AdminTab>
          items={ADMIN_DOCK_ITEMS}
          activeScreen={adminTab}
          onSelect={setAdminTab}
          variant="desktop"
          layoutGroup="avelon-admin-dock"
          ariaLabel="Admin console navigation"
        />
      </div>
    )
  ) : isAuthOrOnboarding ? (
    <AnimatePresence mode="wait">
      <motion.div
        key={screen}
        initial={{ opacity: 0, scale: motionFactor === 0 ? 1 : 0.985 }}
        animate={{ opacity: 1, scale: 1 }}
        exit={{ opacity: 0, scale: motionFactor === 0 ? 1 : 1.01 }}
        transition={{ duration: pageTransitionDuration, ease: AVELON_EASE }}
        className={isMobilePreview ? 'min-h-full flex flex-col' : 'min-h-screen flex flex-col'}
      >
        {renderMainContent()}
      </motion.div>
    </AnimatePresence>
  ) : isMobilePreview ? (
    <div className="relative h-full flex flex-col avelon-canvas text-slate-900 dark:text-slate-100">
      <header className="relative sticky top-0 z-30 h-14 px-3.5 avelon-canvas/95 backdrop-blur-md border-b avelon-border flex items-center justify-between gap-2 shrink-0">
        <button
          type="button"
          onClick={() => navigateTo('home')}
          className="font-display text-base font-extrabold tracking-tight text-slate-900 dark:text-white whitespace-nowrap shrink-0 cursor-pointer inline-flex items-center gap-2 min-w-0"
        >
          <motion.img
            src="/pwa-192x192.png"
            alt="Avelon logo"
            whileTap={{ scale: 0.9 }}
            className="w-8 h-8 rounded-[9px] shrink-0 shadow-sm object-cover"
          />
          <span className="truncate">Avelon</span>
        </button>
        <div className="flex items-center gap-1.5 shrink-0">
          {isAuthenticated && (
            <NotificationsCenter
              refreshSignal={notifRefresh}
              isSignedIn={isAuthenticated}
              hasServerSession={Boolean(authUser)}
              contained
              onNavigate={navigateTo}
            />
          )}
        </div>
        <RoutePulseBar pulseKey={pageTransitionKey} />
      </header>

      <main ref={mainScrollRef} className="flex-1 overflow-y-auto overflow-x-hidden px-4 pt-4 pb-24">
        {renderedPage}
      </main>

      <FloatingDock<AppScreen>
        items={customerNavItems}
        activeScreen={screen}
        onSelect={navigateTo}
        variant="frame"
        layoutGroup="avelon-customer-dock"
      />
    </div>
  ) : (
    <div className="min-h-screen avelon-canvas text-slate-900 dark:text-slate-100 flex flex-col">
      <header className="relative sticky top-0 z-30 avelon-canvas/95 backdrop-blur-md border-b avelon-border">
        <div className="max-w-5xl mx-auto px-3 sm:px-6 h-15 flex items-center justify-between gap-2 sm:gap-4">
          <button
            type="button"
            onClick={() => navigateTo('home')}
            className="font-display text-base sm:text-lg font-extrabold tracking-tight text-slate-900 dark:text-white whitespace-nowrap shrink-0 cursor-pointer inline-flex items-center gap-2 sm:gap-2.5 min-w-0"
          >
            <motion.img
              src="/pwa-192x192.png"
              alt="Avelon logo"
              whileHover={{ rotate: -4, scale: 1.05 }}
              whileTap={{ scale: 0.92 }}
              className="w-8 h-8 sm:w-9 sm:h-9 rounded-[10px] shrink-0 shadow-sm object-cover"
            />
            <span>Avelon</span>
          </button>
          <div className="flex items-center gap-1.5 sm:gap-2 shrink-0">
            {isAuthenticated && (
              <NotificationsCenter
                refreshSignal={notifRefresh}
                isSignedIn={isAuthenticated}
                hasServerSession={Boolean(authUser)}
                onNavigate={navigateTo}
              />
            )}
          </div>
        </div>
        <RoutePulseBar pulseKey={pageTransitionKey} />
      </header>

      <main ref={mainScrollRef} className="flex-1 w-full max-w-5xl mx-auto px-4 sm:px-6 py-5 sm:py-7 pb-28 overflow-x-clip">
        {renderedPage}
      </main>

      <FloatingDock<AppScreen>
        items={customerNavItems}
        activeScreen={screen}
        onSelect={navigateTo}
        variant="desktop"
        layoutGroup="avelon-customer-dock"
      />
    </div>
  );

  return (
    <MotionConfig reducedMotion={devConfig.motionPreset === 'reduced' ? 'always' : 'user'}>
      <div className="min-h-screen avelon-outer-bg print:min-h-0 print:bg-white">
        {/* Hide the entire app chrome/frame when printing so ONLY the receipt prints */}
        <div className={receiptApp ? 'print:hidden' : ''}>
          {isMobilePreview ? (
            <div className="min-h-screen flex items-center justify-center p-4 sm:p-8">
              <motion.div
                layout
                transition={{ duration: 0.35, ease: AVELON_EASE }}
                className="relative w-full max-w-[412px] h-[min(840px,92vh)] rounded-[34px] border-[8px] border-slate-900 dark:border-slate-700 shadow-2xl overflow-hidden avelon-canvas flex flex-col"
              >
                <div
                  ref={mobileFrameScrollRef}
                  className={`flex-1 min-h-0 ${
                    isAuthOrOnboarding || (isAdminConsole && !isAuthenticatedAdmin)
                      ? 'overflow-y-auto'
                      : 'overflow-hidden'
                  }`}
                >
                  {appShell}
                </div>

                <AnimatePresence>
                  {showSplash && (
                    <AvelonSplash onComplete={handleSplashComplete} contained />
                  )}
                </AnimatePresence>

                <MpinLockOverlay
                  open={Boolean(isAnyLocked && !isAuthOrOnboarding && !isAdminConsole && !firstTimeSetupOpen)}
                  mode="unlock"
                  verifyMode={authUser ? 'server' : 'cloud'}
                  lockReason={lockReason}
                  userName={authUser?.fullName || profile.fullName || firebaseUser?.displayName || 'Citizen'}
                  userEmail={authUser?.email || profile.email || firebaseUser?.email || ''}
                  contained
                  onUnlocked={(updatedUser) => {
                    if (updatedUser) {
                      setAuthUser(updatedUser);
                      setIsAppLocked(false);
                      navigateTo(
                        updatedUser.role === 'admin'
                          ? 'admin'
                          : updatedUser.role === 'partner'
                            ? 'partner'
                            : 'home'
                      );
                    } else {
                      setIsCloudLocked(false);
                      navigateTo('home');
                    }
                    resetScrollToTop();
                  }}
                  onUsePasswordFallback={handleSignOut}
                />

                <MpinLockOverlay
                  open={Boolean(mpinSetupOpen && (authUser || firebaseUser))}
                  mode="setup"
                  verifyMode={authUser ? 'server' : 'cloud'}
                  userName={authUser?.fullName || profile.fullName || firebaseUser?.displayName || 'Citizen'}
                  userEmail={authUser?.email || profile.email || firebaseUser?.email || ''}
                  hasExistingMpin={Boolean(authUser ? authUser.hasMpin : cloudHasMpin)}
                  contained
                  onSetupComplete={(updatedUser) => {
                    if (updatedUser) {
                      setAuthUser(updatedUser);
                    } else {
                      setCloudHasMpin(true);
                    }
                    setMpinSetupOpen(false);
                  }}
                  onClose={() => setMpinSetupOpen(false)}
                />

                <FirstTimeSecuritySetupModal
                  open={Boolean(firstTimeSetupOpen && firebaseUser && !isAdminConsole)}
                  mode={firstTimeSetupMode}
                  initialHasPassword={cloudHasPassword}
                  initialHasMpin={cloudHasMpin}
                  userName={profile.fullName || firebaseUser?.displayName || 'Citizen'}
                  userEmail={firebaseUser?.email || profile.email || ''}
                  avatarUrl={profile.avatarUrl || firebaseUser?.photoURL || ''}
                  contained
                  onComplete={({ hasPassword, hasMpin, skippedPassword }) => {
                    setCloudHasPassword(hasPassword);
                    setCloudHasMpin(hasMpin);
                    if (skippedPassword && firebaseUser) {
                      setPasswordSkipUid(firebaseUser.uid);
                    }
                    if (firebaseUser) {
                      setJustCompletedSetupUid(firebaseUser.uid);
                    }
                    setIsCloudLocked(false);
                    setFirstTimeSetupOpen(false);
                  }}
                  onClose={() => setFirstTimeSetupOpen(false)}
                />
              </motion.div>
            </div>
          ) : (
            <>
              {appShell}
              <AnimatePresence>
                {showSplash && <AvelonSplash onComplete={handleSplashComplete} />}
              </AnimatePresence>
              <MpinLockOverlay
                open={Boolean(isAnyLocked && !isAuthOrOnboarding && !isAdminConsole && !firstTimeSetupOpen)}
                mode="unlock"
                verifyMode={authUser ? 'server' : 'cloud'}
                lockReason={lockReason}
                userName={authUser?.fullName || profile.fullName || firebaseUser?.displayName || 'Citizen'}
                userEmail={authUser?.email || profile.email || firebaseUser?.email || ''}
                onUnlocked={(updatedUser) => {
                  if (updatedUser) {
                    setAuthUser(updatedUser);
                    setIsAppLocked(false);
                    navigateTo(
                      updatedUser.role === 'admin'
                        ? 'admin'
                        : updatedUser.role === 'partner'
                          ? 'partner'
                          : 'home'
                    );
                  } else {
                    setIsCloudLocked(false);
                    navigateTo('home');
                  }
                  resetScrollToTop();
                }}
                onUsePasswordFallback={handleSignOut}
              />
              <MpinLockOverlay
                open={Boolean(mpinSetupOpen && (authUser || firebaseUser))}
                mode="setup"
                verifyMode={authUser ? 'server' : 'cloud'}
                userName={authUser?.fullName || profile.fullName || firebaseUser?.displayName || 'Citizen'}
                userEmail={authUser?.email || profile.email || firebaseUser?.email || ''}
                hasExistingMpin={Boolean(authUser ? authUser.hasMpin : cloudHasMpin)}
                onSetupComplete={(updatedUser) => {
                  if (updatedUser) {
                    setAuthUser(updatedUser);
                  } else {
                    setCloudHasMpin(true);
                  }
                  setMpinSetupOpen(false);
                }}
                onClose={() => setMpinSetupOpen(false)}
              />
              <FirstTimeSecuritySetupModal
                open={Boolean(firstTimeSetupOpen && firebaseUser && !isAdminConsole)}
                mode={firstTimeSetupMode}
                initialHasPassword={cloudHasPassword}
                initialHasMpin={cloudHasMpin}
                userName={profile.fullName || firebaseUser?.displayName || 'Citizen'}
                userEmail={firebaseUser?.email || profile.email || ''}
                avatarUrl={profile.avatarUrl || firebaseUser?.photoURL || ''}
                onComplete={({ hasPassword, hasMpin, skippedPassword }) => {
                  setCloudHasPassword(hasPassword);
                  setCloudHasMpin(hasMpin);
                  if (skippedPassword && firebaseUser) {
                    setPasswordSkipUid(firebaseUser.uid);
                  }
                  if (firebaseUser) {
                    setJustCompletedSetupUid(firebaseUser.uid);
                  }
                  setIsCloudLocked(false);
                  setFirstTimeSetupOpen(false);
                }}
                onClose={() => setFirstTimeSetupOpen(false)}
              />
            </>
          )}

          <OfflineIndicator />

          {import.meta.env.DEV && DevPhaseDrawer && !isAdminConsole && (
            <Suspense fallback={null}>
              <DevPhaseDrawer
                open={devOpen}
                onToggle={setDevOpen}
                config={devConfig}
                activeScreen={screen}
                onUpdateConfig={updateDevConfig}
                onSelectColor={handleSelectColor}
                onJumpScreen={(next) => {
                  navigateTo(next);
                  if (next === 'partner') updateDevConfig({ role: 'partner' });
                  if (
                    next === 'home' ||
                    next === 'services' ||
                    next === 'applications' ||
                    next === 'profile'
                  ) {
                    updateDevConfig({ role: 'customer' });
                  }
                  resetScrollToTop();
                }}
                onOpenAdmin={handleOpenAdminPortal}
                onReplaySplash={() => {
                  setDevOpen(false);
                  setShowSplash(true);
                }}
                onPreviewLoading={() => {
                  setDevOpen(false);
                  handlePreviewLoading();
                }}
                onLockNow={() => {
                  setDevOpen(false);
                  handleLockNow();
                }}
                onResetSandbox={handleResetSandbox}
              />
            </Suspense>
          )}
        </div>

        <PrintableReceiptModal
          application={receiptApp}
          onClose={() => setReceiptApp(null)}
        />
      </div>
    </MotionConfig>
  );
}
