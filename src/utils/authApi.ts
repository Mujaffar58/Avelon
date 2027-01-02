import {
  AdminSetupStatus,
  AuthUser,
  DeviceSession,
  PartnerDetails,
  SecurityAuditEvent,
} from '../types/avelon';

export type SessionScope = 'customer' | 'partner' | 'admin';

const TAB_SCOPE_KEY = 'avelon_tab_scope';

// Session Bearer token & expected identity live STRICTLY in JS memory — never localStorage/sessionStorage.
let inMemoryToken: string | null = null;
let expectedUserId: string | null = null;
let expectedRole: AuthUser['role'] | null = null;
let sessionMismatchHandler: (() => void) | null = null;

function roleToScope(role: AuthUser['role']): SessionScope {
  if (role === 'admin') return 'admin';
  if (role === 'partner') return 'partner';
  return 'customer';
}

export function getSessionScope(): SessionScope | null {
  try {
    // Clean up legacy shared localStorage scope key that caused cross-window / PWA overrides
    window.localStorage.removeItem('avelon_last_scope');
    const tab = window.sessionStorage.getItem(TAB_SCOPE_KEY);
    if (tab === 'customer' || tab === 'partner' || tab === 'admin') return tab;
  } catch {
    // ignore storage errors
  }
  return null;
}

export function setSessionContext(user: AuthUser | null): void {
  if (!user) {
    expectedUserId = null;
    expectedRole = null;
    try {
      window.sessionStorage.removeItem(TAB_SCOPE_KEY);
    } catch {
      // ignore storage errors
    }
    return;
  }
  expectedUserId = user.id;
  expectedRole = user.role;
  const scope = roleToScope(user.role);
  try {
    // Scope stays strictly per-tab / per-window (sessionStorage), never shared across browser & installed PWA
    window.sessionStorage.setItem(TAB_SCOPE_KEY, scope);
  } catch {
    // ignore storage errors
  }
}

export function clearLastScopeHint(): void {
  try {
    window.localStorage.removeItem('avelon_last_scope');
  } catch {
    // ignore storage errors
  }
}

export function registerSessionMismatchHandler(handler: (() => void) | null): void {
  sessionMismatchHandler = handler;
}

export function notifySessionMismatch(): void {
  if (sessionMismatchHandler) {
    sessionMismatchHandler();
  }
}

export function getAuthToken(): string | null {
  return inMemoryToken;
}

export function setAuthToken(token: string | null): void {
  inMemoryToken = token;
}

export function getIdentityHeaders(scopeOverride?: SessionScope): Record<string, string> {
  const headers: Record<string, string> = {};
  if (inMemoryToken) {
    headers.Authorization = `Bearer ${inMemoryToken}`;
  }
  const scope = scopeOverride ?? (expectedRole ? roleToScope(expectedRole) : getSessionScope());
  if (scope) {
    headers['X-Avelon-Scope'] = scope;
  }
  if (!scopeOverride && expectedUserId) {
    headers['X-Avelon-Expected-User'] = expectedUserId;
  }
  if (!scopeOverride && expectedRole) {
    headers['X-Avelon-Expected-Role'] = expectedRole;
  }
  return headers;
}

export interface ApiError {
  status: number;
  error: string;
  retryAfterSeconds?: number;
  attemptsRemaining?: number;
  forceLogout?: boolean;
  sessionMismatch?: boolean;
}

export type ApiResult<T> = { ok: true; data: T } | { ok: false; err: ApiError };

async function request<T>(
  path: string,
  options: RequestInit = {},
  scopeOverride?: SessionScope,
  opts?: { skipBackendIdentityHeaders?: boolean }
): Promise<ApiResult<T>> {
  const identityHeaders = opts?.skipBackendIdentityHeaders
    ? {}
    : getIdentityHeaders(scopeOverride);
  const headers: Record<string, string> = {
    'Content-Type': 'application/json',
    ...identityHeaders,
    ...((options.headers as Record<string, string>) || {}),
  };

  try {
    const res = await fetch(path, {
      ...options,
      headers,
      credentials: 'include',
    });
    const text = await res.text();
    let payload: Record<string, unknown> = {};
    try {
      payload = text ? (JSON.parse(text) as Record<string, unknown>) : {};
    } catch {
      payload = {};
    }

    if (!res.ok) {
      const mismatch = res.status === 409 && payload.sessionMismatch === true;
      if (mismatch) {
        notifySessionMismatch();
      }
      return {
        ok: false,
        err: {
          status: res.status,
          error:
            typeof payload.error === 'string'
              ? payload.error
              : 'Request failed. Please try again.',
          retryAfterSeconds:
            typeof payload.retryAfterSeconds === 'number'
              ? payload.retryAfterSeconds
              : undefined,
          attemptsRemaining:
            typeof payload.attemptsRemaining === 'number'
              ? payload.attemptsRemaining
              : undefined,
          forceLogout: payload.forceLogout === true,
          sessionMismatch: mismatch,
        },
      };
    }

    return { ok: true, data: payload as T };
  } catch {
    return {
      ok: false,
      err: {
        status: 0,
        error: 'Unable to reach Avelon authentication server.',
      },
    };
  }
}

export async function fetchAdminSetupStatus() {
  return request<AdminSetupStatus>('/api/auth/admin/status', {}, 'admin');
}

export async function claimFirstRunAdmin(input: {
  fullName?: string;
  passcode: string;
  bootstrapToken?: string;
}) {
  const result = await request<{ token: string; user: AuthUser }>(
    '/api/auth/admin/claim',
    {
      method: 'POST',
      body: JSON.stringify(input),
    },
    'admin'
  );
  if (result.ok) {
    setAuthToken(result.data.token);
    setSessionContext(result.data.user);
  }
  return result;
}

export async function loginAdminWithPasscode(passcode: string) {
  const result = await request<{ token: string; user: AuthUser }>(
    '/api/auth/admin/passcode-login',
    {
      method: 'POST',
      body: JSON.stringify({ passcode }),
    },
    'admin'
  );
  if (result.ok) {
    setAuthToken(result.data.token);
    setSessionContext(result.data.user);
  }
  return result;
}

export async function registerCustomer(input: {
  fullName: string;
  email: string;
  phone?: string;
  password: string;
  consentAccepted: boolean;
}) {
  const result = await request<{ token: string; user: AuthUser }>(
    '/api/auth/register',
    {
      method: 'POST',
      body: JSON.stringify(input),
    },
    'customer'
  );
  if (result.ok) {
    setAuthToken(result.data.token);
    setSessionContext(result.data.user);
  }
  return result;
}

export async function applyAsPartner(input: {
  fullName: string;
  email: string;
  phone?: string;
  businessName: string;
  specialty: PartnerDetails['specialty'];
  city: string;
  password: string;
  consentAccepted: boolean;
}) {
  const result = await request<{ token: string; user: AuthUser }>(
    '/api/auth/partner-apply',
    {
      method: 'POST',
      body: JSON.stringify(input),
    },
    'partner'
  );
  if (result.ok) setAuthToken(result.data.token);
  return result;
}

export async function loginWithPassword(email: string, password: string) {
  const result = await request<{ token: string; user: AuthUser }>(
    '/api/auth/login',
    {
      method: 'POST',
      body: JSON.stringify({ email, password }),
    }
  );
  if (result.ok) {
    setAuthToken(result.data.token);
    setSessionContext(result.data.user);
  }
  return result;
}

export async function fetchCurrentSession(scopeOverride?: SessionScope) {
  const result = await request<{ user: AuthUser }>('/api/auth/me', {}, scopeOverride);
  if (result.ok) {
    setSessionContext(result.data.user);
  }
  return result;
}

export async function fetchBackendProfile(options?: {
  scopeOverride?: SessionScope;
  firebaseIdToken?: string;
  expectedAccountId?: string;
}) {
  const isFirebase = Boolean(options?.firebaseIdToken);
  const extraHeaders: Record<string, string> = {};
  if (isFirebase && options?.firebaseIdToken) {
    extraHeaders.Authorization = `Bearer ${options.firebaseIdToken}`;
    extraHeaders['X-Avelon-Auth-Type'] = 'firebase';
  } else if (options?.expectedAccountId) {
    extraHeaders['X-Avelon-Expected-User'] = options.expectedAccountId;
  }
  const result = await request<{ user: AuthUser }>(
    '/api/auth/profile',
    { headers: extraHeaders },
    options?.scopeOverride,
    { skipBackendIdentityHeaders: isFirebase }
  );
  // Only update session context when caller explicitly expects no mismatch or matches expectedAccountId
  if (
    result.ok &&
    !isFirebase &&
    (!options?.expectedAccountId || result.data.user.id === options.expectedAccountId)
  ) {
    setSessionContext(result.data.user);
  }
  return result;
}

export async function updateCustomerProfile(
  input: {
    fullName?: string;
    phone?: string;
    city?: string;
    state?: string;
    language?: 'en' | 'hi';
  },
  options?: { firebaseIdToken?: string; expectedAccountId?: string; scopeOverride?: SessionScope }
) {
  const isFirebase = Boolean(options?.firebaseIdToken);
  const extraHeaders: Record<string, string> = {};
  if (isFirebase && options?.firebaseIdToken) {
    extraHeaders.Authorization = `Bearer ${options.firebaseIdToken}`;
    extraHeaders['X-Avelon-Auth-Type'] = 'firebase';
  } else if (options?.expectedAccountId) {
    extraHeaders['X-Avelon-Expected-User'] = options.expectedAccountId;
  }
  return request<{ ok: boolean; user: AuthUser; updatedFields: string[] }>(
    '/api/auth/profile',
    {
      method: 'PATCH',
      headers: extraHeaders,
      body: JSON.stringify(input),
    },
    options?.scopeOverride,
    { skipBackendIdentityHeaders: isFirebase }
  );
}

export interface PublicSupportConfigResponse {
  deskName: string;
  email: string | null;
  phone: string | null;
  hours: string | null;
  whatsappMode: 'manual_desk';
  hasPublicEmail: boolean;
  hasPublicPhone: boolean;
}

export async function fetchPublicSupportConfig() {
  return request<PublicSupportConfigResponse>('/api/support/config');
}

export async function logoutSession(scopeOverride?: SessionScope) {
  await request<{ ok: boolean }>('/api/auth/logout', { method: 'POST' }, scopeOverride);
  setAuthToken(null);
  setSessionContext(null);
  clearLastScopeHint();
}

export async function setupMpin(input: {
  mpin: string;
  currentMpin?: string;
  currentPassword?: string;
}) {
  return request<{ user: AuthUser }>('/api/auth/mpin/setup', {
    method: 'POST',
    body: JSON.stringify(input),
  });
}

export async function verifyMpin(mpin: string) {
  return request<{ unlocked: boolean; user: AuthUser }>('/api/auth/mpin/verify', {
    method: 'POST',
    body: JSON.stringify({ mpin }),
  });
}

export async function fetchActiveSessions() {
  return request<{ sessions: DeviceSession[] }>('/api/sessions');
}

export async function revokeSession(sessionId: string) {
  return request<{ ok: boolean; revokedCurrent: boolean }>(
    `/api/sessions/${encodeURIComponent(sessionId)}/revoke`,
    { method: 'POST' }
  );
}

export async function revokeOtherSessions() {
  return request<{ ok: boolean; revokedCount: number }>(
    '/api/sessions/revoke-others',
    { method: 'POST' }
  );
}

export async function exportPrivacyData() {
  return request<Record<string, unknown>>('/api/privacy/export');
}

export async function requestAccountDeletion(reason: string) {
  const result = await request<{
    user: AuthUser;
    revokedSessions?: number;
    lifecycleState?: string;
    irreversiblePurgeEnabled?: boolean;
    dataRetentionSummary?: Record<string, unknown>;
  }>('/api/privacy/delete-request', {
    method: 'POST',
    body: JSON.stringify({ reason }),
  });
  if (result.ok) {
    setAuthToken(null);
    setSessionContext(null);
    clearLastScopeHint();
  }
  return result;
}

export async function cancelAccountDeletion(input?: {
  email?: string;
  password?: string;
  firebaseIdToken?: string;
}) {
  const extraHeaders: Record<string, string> = {};
  if (input?.firebaseIdToken) {
    extraHeaders.Authorization = `Bearer ${input.firebaseIdToken}`;
    extraHeaders['X-Avelon-Auth-Type'] = 'firebase';
  }
  const result = await request<{ user: AuthUser; token?: string }>(
    '/api/privacy/cancel-deletion',
    {
      method: 'POST',
      headers: extraHeaders,
      body: JSON.stringify({
        ...(input?.email ? { email: input.email } : {}),
        ...(input?.password ? { password: input.password } : {}),
      }),
    }
  );
  if (result.ok && result.data.token) {
    setAuthToken(result.data.token);
    setSessionContext(result.data.user);
  }
  return result;
}

export async function requestBackendPasswordReset(email: string) {
  return request<{
    ok: boolean;
    status: 'request_received';
    message: string;
    recoveryGuidance?: string;
  }>('/api/auth/forgot-password', {
    method: 'POST',
    body: JSON.stringify({ email }),
  });
}

export async function confirmBackendPasswordReset(token: string, newPassword: string) {
  return request<{ ok: boolean; message: string }>('/api/auth/reset-password', {
    method: 'POST',
    body: JSON.stringify({ token, newPassword }),
  });
}

export async function fetchAdminAuditLog() {
  return request<{ events: SecurityAuditEvent[] }>('/api/admin/audit', {}, 'admin');
}

export async function recordAdminAuditEvent(
  action: 'app_assigned' | 'status_updated',
  targetSummary: string
) {
  await request<{ ok: boolean }>(
    '/api/admin/audit/event',
    {
      method: 'POST',
      body: JSON.stringify({ action, targetSummary }),
    },
    'admin'
  );
}

export async function fetchPartnerApplicants() {
  return request<{ partners: import('../types/avelon').EnrichedPartnerUser[] }>(
    '/api/admin/partners',
    {},
    'admin'
  );
}

export async function decidePartnerApplicant(
  userId: string,
  decision: 'approve' | 'reject' | 'activate' | 'suspend' | 'reactivate',
  options?: { reason?: string; reassignTo?: 'Unassigned' | 'Internal Ops' }
) {
  return request<{
    partner: import('../types/avelon').EnrichedPartnerUser;
    openAssignmentIds?: string[];
    reassignedAppIds?: string[];
    revokedSessionsCount?: number;
    assignmentPolicy?: string;
  }>(
    `/api/admin/partners/${encodeURIComponent(userId)}/decision`,
    {
      method: 'POST',
      body: JSON.stringify({
        decision,
        ...(options?.reason ? { reason: options.reason } : {}),
        ...(options?.reassignTo ? { reassignTo: options.reassignTo } : {}),
      }),
    },
    'admin'
  );
}

export function evaluatePasswordStrength(password: string): {
  score: 0 | 1 | 2 | 3 | 4;
  label: string;
  barColor: string;
} {
  if (!password) return { score: 0, label: 'Enter password', barColor: 'bg-slate-300' };
  let score = 0;
  if (password.length >= 8) score += 1;
  if (/[a-z]/.test(password) && /[A-Z]/.test(password)) score += 1;
  if (/\d/.test(password)) score += 1;
  if (/[^A-Za-z0-9]/.test(password) && password.length >= 10) score += 1;
  if (score <= 1) return { score: 1, label: 'Weak', barColor: 'bg-rose-500' };
  if (score === 2) return { score: 2, label: 'Fair', barColor: 'bg-amber-500' };
  if (score === 3) return { score: 3, label: 'Strong', barColor: 'bg-emerald-500' };
  return { score: 4, label: 'Very Strong', barColor: 'bg-emerald-600' };
}
