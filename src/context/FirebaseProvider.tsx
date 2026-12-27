import {
  createContext,
  ReactNode,
  useCallback,
  useContext,
  useEffect,
  useRef,
  useState,
} from 'react';
import {
  browserPopupRedirectResolver,
  EmailAuthProvider,
  GoogleAuthProvider,
  linkWithCredential,
  onAuthStateChanged,
  sendPasswordResetEmail,
  signInWithCredential,
  signInWithEmailAndPassword,
  signInWithPopup,
  signOut,
  User,
} from 'firebase/auth';
import { ExternalLink, Loader2, ShieldCheck, X } from 'lucide-react';
import {
  auth,
  GOOGLE_OAUTH_CLIENT_ID,
  googleProvider,
} from '../lib/firebase';
import {
  markPasswordLinkedInFirestore,
} from '../services/firestoreSync';

interface GsiCredentialResponse {
  credential?: string;
}

interface GsiPromptNotification {
  isNotDisplayed: () => boolean;
  isSkippedMoment: () => boolean;
  isDismissedMoment: () => boolean;
  getNotDisplayedReason?: () => string;
  getSkippedReason?: () => string;
  getDismissedReason?: () => string;
}

interface GoogleAccountsId {
  initialize: (config: {
    client_id: string;
    callback: (response: GsiCredentialResponse) => void;
    auto_select?: boolean;
    cancel_on_tap_outside?: boolean;
    use_fedcm_for_prompt?: boolean;
    itp_support?: boolean;
    context?: 'signin' | 'signup' | 'use';
  }) => void;
  prompt: (momentListener?: (notification: GsiPromptNotification) => void) => void;
  renderButton: (
    parent: HTMLElement,
    options: {
      theme?: 'outline' | 'filled_blue' | 'filled_black';
      size?: 'large' | 'medium' | 'small';
      type?: 'standard' | 'icon';
      shape?: 'rectangular' | 'pill' | 'circle' | 'square';
      text?: 'signin_with' | 'signup_with' | 'continue_with' | 'signin';
      width?: number;
      logo_alignment?: 'left' | 'center';
    }
  ) => void;
  cancel: () => void;
}

declare global {
  interface Window {
    google?: {
      accounts?: {
        id?: GoogleAccountsId;
      };
    };
  }
}

interface FirebaseContextValue {
  firebaseUser: User | null;
  authReady: boolean;
  signingIn: boolean;
  authError: string | null;
  isFirebaseAdmin: boolean;
  clearAuthError: () => void;
  signInWithGoogle: () => Promise<User | null>;
  signInWithFirebaseEmailPassword: (
    email: string,
    password: string
  ) => Promise<{ ok: true; user: User } | { ok: false; code: string; error: string }>;
  linkPasswordToGoogleUser: (
    password: string
  ) => Promise<{ ok: true } | { ok: false; code: string; error: string }>;
  sendPasswordReset: (
    email: string
  ) => Promise<{ ok: true } | { ok: false; error: string }>;
  signOutGoogle: () => Promise<void>;
}

const FirebaseContext = createContext<FirebaseContextValue>({
  firebaseUser: null,
  authReady: false,
  signingIn: false,
  authError: null,
  isFirebaseAdmin: false,
  clearAuthError: () => undefined,
  signInWithGoogle: async () => null,
  signInWithFirebaseEmailPassword: async () => ({ ok: false, code: 'uninit', error: 'Auth not ready.' }),
  linkPasswordToGoogleUser: async () => ({ ok: false, code: 'uninit', error: 'Auth not ready.' }),
  sendPasswordReset: async () => ({ ok: false, error: 'Auth not ready.' }),
  signOutGoogle: async () => undefined,
});

function formatGoogleAuthError(err: unknown): string {
  const code =
    err && typeof err === 'object' && 'code' in err
      ? String((err as { code?: unknown }).code ?? '')
      : '';
  switch (code) {
    case 'auth/popup-closed-by-user':
    case 'auth/cancelled-popup-request':
      return 'Google account selector was closed before finishing sign-in.';
    case 'auth/popup-blocked':
      return 'Your browser blocked the Google popup. Please allow popups for this site and try again.';
    case 'auth/network-request-failed':
      return 'Network error while connecting to Google. Please check your connection.';
    case 'auth/unauthorized-domain':
      return 'This domain is not yet authorized for Google Sign-In in Firebase Console.';
    default:
      return err instanceof Error
        ? err.message
        : 'Unable to sign in with Google right now.';
  }
}

function waitForGsi(timeoutMs = 3500): Promise<GoogleAccountsId | null> {
  if (typeof window === 'undefined') return Promise.resolve(null);
  if (window.google?.accounts?.id) return Promise.resolve(window.google.accounts.id);

  // Inject script dynamically only if not already present
  const existingScript = document.querySelector<HTMLScriptElement>(
    'script[src^="https://accounts.google.com/gsi/client"]'
  );
  if (!existingScript) {
    const s = document.createElement('script');
    s.src = 'https://accounts.google.com/gsi/client';
    s.async = true;
    s.defer = true;
    document.head.appendChild(s);
  }

  return new Promise((resolve) => {
    const start = Date.now();
    const timer = window.setInterval(() => {
      if (window.google?.accounts?.id) {
        window.clearInterval(timer);
        resolve(window.google.accounts.id);
        return;
      }
      if (Date.now() - start >= timeoutMs) {
        window.clearInterval(timer);
        resolve(null);
      }
    }, 80);
  });
}

export function FirebaseProvider({ children }: { children: ReactNode }) {
  const [firebaseUser, setFirebaseUser] = useState<User | null>(null);
  const [authReady, setAuthReady] = useState(false);
  const [signingIn, setSigningIn] = useState(false);
  const [authError, setAuthError] = useState<string | null>(null);
  const [isFirebaseAdmin, setIsFirebaseAdmin] = useState(false);

  // In-page Google Account Picker Modal state (avoids full-page redirects on mobile / PWA)
  const [chooserOpen, setChooserOpen] = useState(false);
  const [chooserHint, setChooserHint] = useState('');
  const [chooserGsiReady, setChooserGsiReady] = useState(false);
  const [chooserBusy, setChooserBusy] = useState(false);
  const gsiButtonRef = useRef<HTMLDivElement | null>(null);
  const pendingResolveRef = useRef<((user: User | null) => void) | null>(null);
  const gsiInitializedRef = useRef(false);
  const activeCredentialHandlerRef = useRef<((idToken: string) => void) | null>(null);

  useEffect(() => {
    const unsubscribe = onAuthStateChanged(auth, (user) => {
      setFirebaseUser(user);
      setAuthReady(true);
      // Admin console uses passkey-only server authentication; Google accounts never elevate to admin.
      setIsFirebaseAdmin(false);
    });
    return () => {
      unsubscribe();
    };
  }, []);

  const finishPendingAuth = useCallback((user: User | null, errorMsg?: string | null) => {
    setChooserOpen(false);
    setChooserBusy(false);
    setSigningIn(false);
    if (errorMsg) {
      setAuthError(errorMsg);
    }
    const resolver = pendingResolveRef.current;
    pendingResolveRef.current = null;
    activeCredentialHandlerRef.current = null;
    if (resolver) resolver(user);
  }, []);

  const exchangeGoogleIdToken = useCallback(
    async (idToken: string) => {
      setChooserBusy(true);
      setAuthError(null);
      try {
        const credential = GoogleAuthProvider.credential(idToken);
        const userCred = await signInWithCredential(auth, credential);
        finishPendingAuth(userCred.user, null);
      } catch (err) {
        finishPendingAuth(null, formatGoogleAuthError(err));
      }
    },
    [finishPendingAuth]
  );

  // Render the official Google inline account button whenever the fallback modal opens
  useEffect(() => {
    if (!chooserOpen || !chooserGsiReady || !gsiButtonRef.current) return;
    const gsi = window.google?.accounts?.id;
    if (!gsi) return;
    gsiButtonRef.current.innerHTML = '';
    try {
      gsi.renderButton(gsiButtonRef.current, {
        theme: 'outline',
        size: 'large',
        type: 'standard',
        shape: 'pill',
        text: 'continue_with',
        width: Math.min(320, Math.max(240, gsiButtonRef.current.clientWidth || 300)),
        logo_alignment: 'left',
      });
    } catch {
      setChooserGsiReady(false);
    }
  }, [chooserOpen, chooserGsiReady]);

  const clearAuthError = useCallback(() => setAuthError(null), []);

  const runStandardFirebasePopup = useCallback(async () => {
    setChooserBusy(true);
    setAuthError(null);
    try {
      const cred = await signInWithPopup(
        auth,
        googleProvider,
        browserPopupRedirectResolver
      );
      finishPendingAuth(cred.user, null);
    } catch (err) {
      finishPendingAuth(null, formatGoogleAuthError(err));
    }
  }, [finishPendingAuth]);

  const signInWithGoogle = useCallback(async (): Promise<User | null> => {
    // Cancel any stale pending request cleanly
    if (pendingResolveRef.current) {
      const prev = pendingResolveRef.current;
      pendingResolveRef.current = null;
      prev(null);
    }

    setSigningIn(true);
    setAuthError(null);
    setChooserHint('');

    return new Promise<User | null>((resolve) => {
      pendingResolveRef.current = resolve;
      activeCredentialHandlerRef.current = (idToken: string) => {
        void exchangeGoogleIdToken(idToken);
      };

      void (async () => {
        if (!GOOGLE_OAUTH_CLIENT_ID) {
          setChooserGsiReady(false);
          setChooserHint('Choose how to open the Google account selector below.');
          setChooserOpen(true);
          return;
        }

        const gsi = await waitForGsi(3500);
        if (!gsi) {
          // Script blocked or offline — keep user inside our modal with direct popup option
          setChooserGsiReady(false);
          setChooserHint(
            'Your browser blocked the inline Google picker. You can open the Google account popup window below.'
          );
          setChooserOpen(true);
          return;
        }

        const isInIframe = (() => {
          try {
            return window.self !== window.top;
          } catch {
            return true;
          }
        })();

        const canUseFedCm = (() => {
          if (isInIframe) return false;
          try {
            const docWithPolicy = document as Document & {
              featurePolicy?: { allowsFeature?: (name: string) => boolean };
              permissionsPolicy?: { allowsFeature?: (name: string) => boolean };
            };
            const policy = docWithPolicy.featurePolicy ?? docWithPolicy.permissionsPolicy;
            if (policy && typeof policy.allowsFeature === 'function') {
              return Boolean(policy.allowsFeature('identity-credentials-get'));
            }
          } catch {
            return false;
          }
          return true;
        })();

        try {
          if (!gsiInitializedRef.current) {
            gsi.initialize({
              client_id: GOOGLE_OAUTH_CLIENT_ID,
              auto_select: false,
              cancel_on_tap_outside: true,
              use_fedcm_for_prompt: canUseFedCm,
              itp_support: true,
              context: 'signin',
              callback: (resp) => {
                if (resp?.credential && activeCredentialHandlerRef.current) {
                  activeCredentialHandlerRef.current(resp.credential);
                } else {
                  finishPendingAuth(
                    null,
                    'No Google account credential was returned. Please try again.'
                  );
                }
              },
            });
            gsiInitializedRef.current = true;
          }

          let fallbackShown = false;
          const openInlineChooser = (hint: string) => {
            if (fallbackShown || !pendingResolveRef.current) return;
            fallbackShown = true;
            setChooserGsiReady(true);
            setChooserHint(hint);
            setChooserOpen(true);
          };

          // In embedded frames without identity-credentials-get, skip One Tap/FedCM prompt()
          // so Chrome never logs a FedCM NotAllowedError, and open the inline chooser directly.
          if (!canUseFedCm) {
            openInlineChooser('Select your Google email address below to continue without leaving Avelon.');
            return;
          }

          // Safety timer in case a browser neither renders prompt nor fires notification
          const safetyTimer = window.setTimeout(() => {
            if (!fallbackShown && pendingResolveRef.current) {
              openInlineChooser('Select your Google email address below to sign in.');
            }
          }, 1800);

          gsi.prompt((notification) => {
            if (!pendingResolveRef.current) {
              window.clearTimeout(safetyTimer);
              return;
            }
            if (notification.isNotDisplayed() || notification.isSkippedMoment()) {
              window.clearTimeout(safetyTimer);
              openInlineChooser('Select your Google email address below to continue.');
              return;
            }
            if (notification.isDismissedMoment()) {
              window.clearTimeout(safetyTimer);
              const reason = notification.getDismissedReason?.() || '';
              if (reason === 'credential_returned') return;
              openInlineChooser('Tap Continue with Google below to choose your email.');
            }
          });
        } catch {
          setChooserGsiReady(false);
          setChooserHint('Tap below to open the Google account popup window.');
          setChooserOpen(true);
        }
      })();
    });
  }, [exchangeGoogleIdToken, finishPendingAuth]);

  const linkPasswordToGoogleUser = useCallback(
    async (
      password: string
    ): Promise<{ ok: true } | { ok: false; code: string; error: string }> => {
      const current = auth.currentUser;
      if (!current || !current.email) {
        return {
          ok: false,
          code: 'auth/no-current-user',
          error: 'Please sign in with Google first before setting a password.',
        };
      }
      try {
        const cred = EmailAuthProvider.credential(current.email, password);
        await linkWithCredential(current, cred);
        await current.reload().catch(() => undefined);
        await current.getIdToken(true).catch(() => undefined);
        if (auth.currentUser) {
          setFirebaseUser(auth.currentUser);
        }
        await markPasswordLinkedInFirestore().catch(() => undefined);
        return { ok: true };
      } catch (err) {
        const code =
          err && typeof err === 'object' && 'code' in err
            ? String((err as { code?: unknown }).code ?? '')
            : 'unknown';
        if (code === 'auth/provider-already-linked') {
          await current.reload().catch(() => undefined);
          await current.getIdToken(true).catch(() => undefined);
          await markPasswordLinkedInFirestore().catch(() => undefined);
          return { ok: true };
        }
        if (code === 'auth/operation-not-allowed') {
          return {
            ok: false,
            code,
            error:
              'Email/Password login is not enabled yet in Firebase Console. Enable "Email/Password" under Authentication → Sign-in method to link a password.',
          };
        }
        if (code === 'auth/weak-password') {
          return { ok: false, code, error: 'Please choose a stronger password (at least 6–8 characters).' };
        }
        if (code === 'auth/requires-recent-login') {
          return { ok: false, code, error: 'Please sign in with Google again to confirm password linking.' };
        }
        if (code === 'auth/credential-already-in-use') {
          return { ok: false, code, error: 'This email is already linked to another password account.' };
        }
        return {
          ok: false,
          code,
          error: err instanceof Error ? err.message : 'Unable to link password right now.',
        };
      }
    },
    []
  );

  const signInWithFirebaseEmailPassword = useCallback(
    async (
      emailInput: string,
      passwordInput: string
    ): Promise<{ ok: true; user: User } | { ok: false; code: string; error: string }> => {
      try {
        const res = await signInWithEmailAndPassword(
          auth,
          emailInput.trim(),
          passwordInput
        );
        return { ok: true, user: res.user };
      } catch (err) {
        const code =
          err && typeof err === 'object' && 'code' in err
            ? String((err as { code?: unknown }).code ?? '')
            : 'unknown';
        if (code === 'auth/operation-not-allowed') {
          return {
            ok: false,
            code,
            error:
              'Email/Password sign-in is not yet enabled in Firebase Console. Please use Continue with Google or enable Email/Password under Authentication → Sign-in method.',
          };
        }
        if (code === 'auth/too-many-requests') {
          return {
            ok: false,
            code,
            error: 'Too many failed attempts. Please wait a moment and try again.',
          };
        }
        if (code === 'auth/user-disabled') {
          return { ok: false, code, error: 'This account has been disabled.' };
        }
        return {
          ok: false,
          code,
          error: 'Invalid email or password.',
        };
      }
    },
    []
  );

  const sendPasswordReset = useCallback(async (emailRaw: string) => {
    const cleanEmail = emailRaw.trim();
    if (!cleanEmail || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(cleanEmail)) {
      return { ok: false as const, error: 'Enter your registered email address first.' };
    }
    try {
      await sendPasswordResetEmail(auth, cleanEmail);
      return { ok: true as const };
    } catch (err) {
      const code =
        err && typeof err === 'object' && 'code' in err
          ? String((err as { code?: unknown }).code ?? '')
          : '';
      if (code === 'auth/too-many-requests') {
        return { ok: false as const, error: 'Too many reset requests. Please wait and try again.' };
      }
      if (code === 'auth/invalid-email') {
        return { ok: false as const, error: 'Please enter a valid email address.' };
      }
      return {
        ok: false as const,
        error: 'If this email is registered with Firebase, a reset link will be sent shortly.',
      };
    }
  }, []);

  const signOutGoogle = useCallback(async () => {
    setAuthError(null);
    setIsFirebaseAdmin(false);
    try {
      window.google?.accounts?.id?.cancel?.();
    } catch {
      // ignore GSI cancel edge errors
    }
    try {
      await signOut(auth);
    } catch {
      // ignore sign-out edge errors
    }
  }, []);

  return (
    <FirebaseContext.Provider
      value={{
        firebaseUser,
        authReady,
        signingIn,
        authError,
        isFirebaseAdmin,
        clearAuthError,
        signInWithGoogle,
        signInWithFirebaseEmailPassword,
        linkPasswordToGoogleUser,
        sendPasswordReset,
        signOutGoogle,
      }}
    >
      {children}

      {/* Inline In-App Google Account Chooser Popup (Never Redirects the Page) */}
      {chooserOpen && (
        <div
          className="fixed inset-0 z-[100] flex items-center justify-center p-4 bg-slate-950/60 backdrop-blur-xs"
          role="dialog"
          aria-modal="true"
          aria-label="Choose your Google account"
        >
          <div className="w-full max-w-sm rounded-2xl bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 shadow-2xl p-6 space-y-4">
            <div className="flex items-start justify-between gap-3">
              <div className="flex items-center gap-2.5 min-w-0">
                <img
                  src="/pwa-192x192.png"
                  alt="Avelon"
                  className="w-9 h-9 rounded-xl shadow-xs shrink-0 object-cover"
                />
                <div className="min-w-0">
                  <h2 className="font-display text-base font-bold text-slate-900 dark:text-white leading-snug">
                    Choose Google Account
                  </h2>
                  <p className="text-[11px] text-slate-500 dark:text-slate-400">
                    Sign in directly without leaving Avelon
                  </p>
                </div>
              </div>
              <button
                type="button"
                aria-label="Close Google sign-in popup"
                disabled={chooserBusy}
                onClick={() => {
                  try {
                    window.google?.accounts?.id?.cancel?.();
                  } catch {
                    // ignore
                  }
                  finishPendingAuth(null, null);
                }}
                className="w-8 h-8 rounded-lg border border-slate-200 dark:border-slate-700 text-slate-500 hover:text-slate-900 dark:hover:text-white flex items-center justify-center cursor-pointer shrink-0 disabled:opacity-50"
              >
                <X className="w-4 h-4" />
              </button>
            </div>

            {chooserHint && (
              <p className="text-xs text-slate-600 dark:text-slate-300 leading-relaxed">
                {chooserHint}
              </p>
            )}

            {chooserBusy ? (
              <div className="py-6 flex flex-col items-center justify-center gap-2 text-xs text-slate-600 dark:text-slate-300">
                <Loader2 className="w-5 h-5 animate-spin text-accent" />
                <span>Verifying your Google account…</span>
              </div>
            ) : (
              <div className="space-y-3">
                {chooserGsiReady && (
                  <div className="flex justify-center min-h-[44px] w-full overflow-hidden">
                    <div ref={gsiButtonRef} className="w-full flex justify-center" />
                  </div>
                )}

                {chooserGsiReady && (
                  <div className="relative flex items-center py-0.5">
                    <div className="flex-1 border-t border-slate-200 dark:border-slate-800" />
                    <span className="px-2.5 text-[10px] uppercase tracking-wide text-slate-400">
                      or
                    </span>
                    <div className="flex-1 border-t border-slate-200 dark:border-slate-800" />
                  </div>
                )}

                <button
                  type="button"
                  onClick={() => void runStandardFirebasePopup()}
                  className="w-full min-h-[42px] px-4 rounded-full border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950 hover:border-accent text-xs font-semibold text-slate-800 dark:text-slate-100 inline-flex items-center justify-center gap-2 cursor-pointer transition-colors"
                >
                  <ExternalLink className="w-3.5 h-3.5 text-accent shrink-0" />
                  <span>Open Google Account Popup Window</span>
                </button>
              </div>
            )}

            <p className="pt-2 border-t border-slate-100 dark:border-slate-800 text-[11px] text-slate-500 dark:text-slate-400 flex items-center gap-1.5">
              <ShieldCheck className="w-3.5 h-3.5 text-accent shrink-0" />
              <span>Your email is verified securely via Google OAuth.</span>
            </p>
          </div>
        </div>
      )}
    </FirebaseContext.Provider>
  );
}

export function useFirebase(): FirebaseContextValue {
  return useContext(FirebaseContext);
}
