import {
  collection,
  deleteDoc,
  doc,
  getDoc,
  getDocs,
  limit,
  onSnapshot,
  query,
  serverTimestamp,
  setDoc,
  Unsubscribe,
  updateDoc,
  where,
} from 'firebase/firestore';
import { auth, db, handleFirestoreError, OperationType } from '../lib/firebase';
import {
  ApplicationRecord,
  ApplicationStatus,
  NotificationItem,
  NotificationKind,
  PanApplicantType,
  PanDetailsPayload,
  PanDispatchMode,
  PanFormType,
  PanProcessingMethod,
  PanServiceType,
  PaymentStatus,
  PayoutStatus,
  ServiceModuleId,
  ServiceRouteId,
  SupportTicket,
  SupportTicketStatus,
  UploadedDocMeta,
  UserProfile,
  VaultDocument,
} from '../types/avelon';
import {
  hashMpinPbkdf2,
  validateMpinFormat,
  verifyMpinPbkdf2,
} from './mpinCrypto';

function sanitizeId(raw: string, fallbackPrefix: string): string {
  const cleaned = raw.replace(/[^a-zA-Z0-9_-]/g, '-').slice(0, 60);
  return cleaned.length > 0 ? cleaned : `${fallbackPrefix}-${Date.now()}`;
}

function clampStr(raw: string | undefined | null, max: number): string {
  return String(raw ?? '').trim().slice(0, max);
}

function timestampToIso(value: unknown): string {
  if (
    value &&
    typeof value === 'object' &&
    'toDate' in value &&
    typeof (value as { toDate?: unknown }).toDate === 'function'
  ) {
    try {
      return (value as { toDate: () => Date }).toDate().toISOString();
    } catch {
      return new Date().toISOString();
    }
  }
  if (typeof value === 'string' && !Number.isNaN(Date.parse(value))) {
    return value;
  }
  return new Date().toISOString();
}

function formatDisplayDate(iso: string): string {
  try {
    return new Date(iso).toLocaleDateString('en-IN', {
      day: '2-digit',
      month: 'short',
      year: 'numeric',
    });
  } catch {
    return iso.slice(0, 10);
  }
}

function sanitizeDocsForFirestore(docs: UploadedDocMeta[] | undefined): UploadedDocMeta[] {
  if (!Array.isArray(docs)) return [];
  return docs.slice(0, 15).map((d, idx) => {
    const clean: UploadedDocMeta = {
      id: sanitizeId(d.id || `doc-${idx}`, 'doc'),
      label: clampStr(d.label || 'Document', 120),
      fileName: clampStr(d.fileName || 'document.pdf', 160),
      fileSizeBytes: Number.isFinite(d.fileSizeBytes) ? Math.max(0, Math.min(d.fileSizeBytes, 10000000)) : 0,
      mimeType: clampStr(d.mimeType || 'application/pdf', 100),
      verifiedLocal: Boolean(d.verifiedLocal),
      uploadedAt: clampStr(d.uploadedAt || 'Today', 40),
      status: d.status || 'Submitted',
    };
    if (d.reuploadNote) clean.reuploadNote = clampStr(d.reuploadNote, 240);
    if (d.vaultFileId) clean.vaultFileId = clampStr(d.vaultFileId, 128);
    if (typeof d.encrypted === 'boolean') clean.encrypted = d.encrypted;
    if (d.sha256Short) clean.sha256Short = clampStr(d.sha256Short, 32);
    if (typeof d.required === 'boolean') clean.required = d.required;
    if (d.docCategory) clean.docCategory = clampStr(d.docCategory, 40);
    return clean;
  });
}

function safeParsePanDetails(raw: unknown): PanDetailsPayload | undefined {
  if (!raw || typeof raw !== 'string') return undefined;
  try {
    const parsed = JSON.parse(raw) as PanDetailsPayload;
    return parsed && typeof parsed === 'object' ? parsed : undefined;
  } catch {
    return undefined;
  }
}

function serializePanDetails(details: PanDetailsPayload | undefined): string | undefined {
  if (!details) return undefined;
  // Security safeguard: never persist raw 12-digit Aadhaar inside Firestore
  const safeCopy: PanDetailsPayload = {
    ...details,
    aadhaarLast4: details.aadhaarLast4
      ? details.aadhaarLast4.replace(/\D/g, '').slice(-4)
      : undefined,
  };
  try {
    const json = JSON.stringify(safeCopy);
    return json.length <= 7950 ? json : json.slice(0, 7950);
  } catch {
    return undefined;
  }
}

const FORBIDDEN_SERVICE_DETAIL_KEYS = new Set([
  'otp',
  'password',
  'aadhaarnumber',
  'rawaadhaar',
  'dsckey',
  'dscprivatekey',
  'privatekey',
  'biometric',
  'biometrics',
  'pin',
  'mpin',
  'evc',
]);

function safeParseServiceDetails(raw: unknown): Record<string, unknown> | undefined {
  if (!raw || typeof raw !== 'string') return undefined;
  try {
    const parsed = JSON.parse(raw) as Record<string, unknown>;
    return parsed && typeof parsed === 'object' && !Array.isArray(parsed) ? parsed : undefined;
  } catch {
    return undefined;
  }
}

function serializeServiceDetails(
  details: Record<string, unknown> | undefined
): string | undefined {
  if (!details || typeof details !== 'object') return undefined;
  const clean: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(details)) {
    if (FORBIDDEN_SERVICE_DETAIL_KEYS.has(k.toLowerCase())) continue;
    if (k === 'aadhaarLast4' && typeof v === 'string') {
      clean[k] = v.replace(/\D/g, '').slice(-4);
      continue;
    }
    clean[k] = v;
  }
  try {
    const json = JSON.stringify(clean);
    return json.length <= 9900 ? json : json.slice(0, 9900);
  } catch {
    return undefined;
  }
}

function mapDocToApplicationRecord(id: string, data: Record<string, unknown>): ApplicationRecord {
  const createdIso = timestampToIso(data.createdAt);
  const updatedIso = timestampToIso(data.updatedAt);
  const docsRaw = Array.isArray(data.documents) ? (data.documents as UploadedDocMeta[]) : [];
  const govtFee = Number(data.govtFee ?? 0) || 0;
  const serviceFee = Number(data.serviceFee ?? 0) || 0;
  const gstAmount = Number(data.gstAmount ?? 0) || 0;
  const totalAmount = Number(data.totalAmount ?? govtFee + serviceFee + gstAmount) || 0;
  const status = (String(data.status ?? 'Submitted') as ApplicationStatus);
  const paymentStatus = (String(data.paymentStatus ?? 'sandbox_confirmed') as PaymentStatus);

  return {
    id: String(data.id ?? id),
    ownerId: data.ownerId ? String(data.ownerId) : undefined,
    serviceId: String(data.serviceId ?? 'service'),
    serviceTitle: String(data.serviceTitle ?? 'Citizen Service'),
    categoryLabel: String(data.categoryLabel ?? 'Services'),
    applicantName: String(data.applicantName ?? 'Applicant'),
    mobileMasked: String(data.mobileMasked ?? 'Not provided'),
    email: String(data.email ?? ''),
    stateCity: String(data.stateCity ?? ''),
    idReferenceMasked: String(data.idReferenceMasked ?? '—'),
    govtFee,
    serviceFee,
    gstAmount,
    totalAmount,
    status,
    paymentStatus,
    paymentMode: String(data.paymentMode ?? (paymentStatus === 'verified' ? 'Payment Verified' : 'Sandbox (₹0 Charged)')),
    upiRefMasked: data.upiRefMasked ? String(data.upiRefMasked) : undefined,
    assignedTo: String(data.assignedTo ?? 'Unassigned'),
    assignedTeamType: String(data.assignedTeamType ?? 'Internal Ops'),
    assignedPartnerUserId: data.assignedPartnerUserId ? String(data.assignedPartnerUserId) : undefined,
    actionRequiredDocLabel: data.actionRequiredDocLabel ? String(data.actionRequiredDocLabel) : undefined,
    notes: String(data.notes ?? ''),
    submittedAt: String(data.submittedAt ?? formatDisplayDate(createdIso)),
    updatedAt: formatDisplayDate(updatedIso),
    createdAtIso: createdIso,
    payoutStatus: data.payoutStatus ? (String(data.payoutStatus) as PayoutStatus) : undefined,
    settledAt: data.settledAt ? String(data.settledAt) : undefined,
    escalated: Boolean(data.escalated),
    escalationReason: data.escalationReason ? String(data.escalationReason) : undefined,
    documents: docsRaw,
    publicTimeline: [],
    panServiceType: data.panServiceType ? (String(data.panServiceType) as PanServiceType) : undefined,
    panFormType: data.panFormType ? (String(data.panFormType) as PanFormType) : undefined,
    panApplicantType: data.panApplicantType ? (String(data.panApplicantType) as PanApplicantType) : undefined,
    panCategory: data.panCategory ? String(data.panCategory) : undefined,
    panProcessingMethod: data.panProcessingMethod ? (String(data.panProcessingMethod) as PanProcessingMethod) : undefined,
    panDispatchMode: data.panDispatchMode ? (String(data.panDispatchMode) as PanDispatchMode) : undefined,
    panAckNumber: data.panAckNumber ? String(data.panAckNumber) : undefined,
    adminRemarks: data.adminRemarks ? String(data.adminRemarks) : undefined,
    correctionRequestNote: data.correctionRequestNote ? String(data.correctionRequestNote) : undefined,
    ackDocName: data.ackDocName ? String(data.ackDocName) : undefined,
    finalPanDocName: data.finalPanDocName ? String(data.finalPanDocName) : undefined,
    panDetails: safeParsePanDetails(data.panDetailsJson),
    serviceModule: data.serviceModule ? (String(data.serviceModule) as ServiceModuleId) : undefined,
    serviceOption: data.serviceOption ? String(data.serviceOption) : undefined,
    serviceRoute: data.serviceRoute ? (String(data.serviceRoute) as ServiceRouteId) : undefined,
    officialRefNumber: data.officialRefNumber ? String(data.officialRefNumber) : undefined,
    appointmentDetails: data.appointmentDetails ? String(data.appointmentDetails) : undefined,
    serviceDetails: safeParseServiceDetails(data.serviceDetailsJson),
  };
}

export interface CloudSecurityState {
  hasPassword: boolean;
  passwordLinkedAt?: string;
  hasMpin: boolean;
  failedAttempts: number;
  lockedUntilMs: number;
}

const MAX_CLOUD_MPIN_ATTEMPTS = 5;
const BASE_CLOUD_LOCKOUT_MS = 30_000;
const MAX_CLOUD_LOCKOUT_MS = 5 * 60_000;

const BOOTSTRAPPED_ADMIN_EMAIL = 'mustufasumrah@gmail.com';

export async function checkIsFirestoreAdmin(uid: string): Promise<boolean> {
  if (!uid) return false;
  const current = auth.currentUser;
  if (
    current &&
    current.uid === uid &&
    current.emailVerified &&
    current.email?.trim().toLowerCase() === BOOTSTRAPPED_ADMIN_EMAIL
  ) {
    return true;
  }
  try {
    const snap = await getDoc(doc(db, 'admins', uid));
    return snap.exists() && snap.data()?.active === true;
  } catch {
    return false;
  }
}

export async function loadCloudSecurityState(): Promise<CloudSecurityState> {
  const user = auth.currentUser;
  if (!user) {
    return { hasPassword: false, hasMpin: false, failedAttempts: 0, lockedUntilMs: 0 };
  }
  const providerHasPassword = user.providerData.some((p) => p.providerId === 'password');
  let profileHasPassword = false;
  let passwordLinkedAt: string | undefined;
  let profileHasMpin = false;
  let lockExists = false;
  let failedAttempts = 0;
  let lockedUntilMs = 0;

  try {
    const profileSnap = await getDoc(doc(db, 'users', user.uid));
    if (profileSnap.exists()) {
      const data = profileSnap.data();
      profileHasPassword = Boolean(data.hasPassword);
      passwordLinkedAt = data.passwordLinkedAt ? String(data.passwordLinkedAt) : undefined;
      profileHasMpin = Boolean(data.hasMpin);
    }
  } catch {
    // non-blocking
  }

  try {
    const lockSnap = await getDoc(doc(db, 'users', user.uid, 'security', 'lock'));
    if (lockSnap.exists()) {
      const lockData = lockSnap.data();
      lockExists = typeof lockData.mpinHash === 'string' && lockData.mpinHash.startsWith('pbkdf2$');
      failedAttempts = Number(lockData.failedAttempts ?? 0) || 0;
      lockedUntilMs = Number(lockData.lockedUntilMs ?? 0) || 0;
    }
  } catch {
    // non-blocking
  }

  return {
    hasPassword: providerHasPassword || profileHasPassword,
    passwordLinkedAt,
    hasMpin: lockExists || profileHasMpin,
    failedAttempts,
    lockedUntilMs,
  };
}

export async function markPasswordLinkedInFirestore(): Promise<void> {
  const user = auth.currentUser;
  if (!user) return;
  const path = `users/${user.uid}`;
  const iso = new Date().toISOString();
  try {
    const ref = doc(db, 'users', user.uid);
    const snap = await getDoc(ref);
    if (snap.exists()) {
      await updateDoc(ref, {
        hasPassword: true,
        passwordLinkedAt: iso,
        updatedAt: serverTimestamp(),
      });
    } else {
      const safeAvatar = (user.photoURL || '').length <= 65000 ? user.photoURL || '' : '';
      await setDoc(ref, {
        uid: user.uid,
        fullName: clampStr(user.displayName || 'Citizen', 120),
        email: clampStr(user.email || '', 180),
        phoneMasked: clampStr(user.phoneNumber || '', 32),
        city: '',
        state: '',
        avatarUrl: safeAvatar,
        language: 'en',
        role: 'customer',
        hasPassword: true,
        passwordLinkedAt: iso,
        hasMpin: false,
        createdAt: serverTimestamp(),
        updatedAt: serverTimestamp(),
      });
    }
  } catch (error) {
    handleFirestoreError(error, OperationType.WRITE, path);
  }
}

export async function saveCloudMpin(
  newPin: string,
  currentPin?: string
): Promise<{ ok: true } | { ok: false; error: string; status?: number }> {
  const user = auth.currentUser;
  if (!user) {
    return {
      ok: false,
      status: 401,
      error: 'Please sign in to your account first.',
    };
  }
  // Ensure the latest Firebase ID token is active (especially right after linking Email/Password)
  await user.getIdToken().catch(() => undefined);

  const lockRef = doc(db, 'users', user.uid, 'security', 'lock');
  const lockPath = `users/${user.uid}/security/lock`;

  try {
    const existingSnap = await getDoc(lockRef);
    if (existingSnap.exists()) {
      const data = existingSnap.data();
      const lockedUntilMs = Number(data.lockedUntilMs ?? 0) || 0;
      const now = Date.now();
      if (lockedUntilMs > now) {
        const secs = Math.ceil((lockedUntilMs - now) / 1000);
        return { ok: false, status: 423, error: `Locked. Try again in ${secs}s.` };
      }
      const existingHash = String(data.mpinHash ?? '');
      if (existingHash.startsWith('pbkdf2$')) {
        if (!currentPin) {
          return { ok: false, status: 400, error: 'Enter your current 4-digit MPIN first.' };
        }
        const match = await verifyMpinPbkdf2(currentPin, existingHash);
        if (!match) {
          const prevAttempts = Number(data.failedAttempts ?? 0) || 0;
          const nextAttempts = prevAttempts + 1;
          const remaining = Math.max(0, MAX_CLOUD_MPIN_ATTEMPTS - nextAttempts);
          if (nextAttempts >= MAX_CLOUD_MPIN_ATTEMPTS) {
            await updateDoc(lockRef, {
              uid: user.uid,
              mpinHash: existingHash,
              failedAttempts: 0,
              lockedUntilMs: now + BASE_CLOUD_LOCKOUT_MS,
              updatedAt: serverTimestamp(),
            });
            return { ok: false, status: 423, error: 'Too many wrong attempts. Locked for 30s.' };
          }
          await updateDoc(lockRef, {
            uid: user.uid,
            mpinHash: existingHash,
            failedAttempts: nextAttempts,
            lockedUntilMs: 0,
            updatedAt: serverTimestamp(),
          });
          return {
            ok: false,
            status: 401,
            error: `Current MPIN does not match. ${remaining} attempt${remaining === 1 ? '' : 's'} left.`,
          };
        }
      }
    }

    const fmt = validateMpinFormat(newPin);
    if (!fmt.ok) {
      return { ok: false, status: 400, error: fmt.error };
    }

    const encodedHash = await hashMpinPbkdf2(newPin);
    await setDoc(lockRef, {
      uid: user.uid,
      mpinHash: encodedHash,
      failedAttempts: 0,
      lockedUntilMs: 0,
      updatedAt: serverTimestamp(),
    });

    // Sync non-secret flag on profile doc
    const profileRef = doc(db, 'users', user.uid);
    const profileSnap = await getDoc(profileRef);
    if (profileSnap.exists()) {
      await updateDoc(profileRef, {
        hasMpin: true,
        updatedAt: serverTimestamp(),
      });
    } else {
      const safeAvatar = (user.photoURL || '').length <= 65000 ? user.photoURL || '' : '';
      await setDoc(profileRef, {
        uid: user.uid,
        fullName: clampStr(user.displayName || 'Citizen', 120),
        email: clampStr(user.email || '', 180),
        phoneMasked: clampStr(user.phoneNumber || '', 32),
        city: '',
        state: '',
        avatarUrl: safeAvatar,
        language: 'en',
        role: 'customer',
        hasPassword: user.providerData.some((p) => p.providerId === 'password'),
        hasMpin: true,
        createdAt: serverTimestamp(),
        updatedAt: serverTimestamp(),
      });
    }

    return { ok: true };
  } catch (error) {
    handleFirestoreError(error, OperationType.WRITE, lockPath);
  }
}

export async function verifyCloudMpin(
  pin: string
): Promise<
  | { ok: true }
  | { ok: false; error: string; retryAfterSeconds?: number; attemptsRemaining?: number; forceLogout?: boolean }
> {
  const user = auth.currentUser;
  if (!user) {
    return { ok: false, error: 'Session expired. Please sign in again.', forceLogout: true };
  }
  const lockRef = doc(db, 'users', user.uid, 'security', 'lock');
  const lockPath = `users/${user.uid}/security/lock`;

  try {
    const snap = await getDoc(lockRef);
    if (!snap.exists()) {
      return { ok: false, error: 'No cloud MPIN configured yet.', forceLogout: true };
    }
    const data = snap.data();
    const existingHash = String(data.mpinHash ?? '');
    const now = Date.now();
    const lockedUntilMs = Number(data.lockedUntilMs ?? 0) || 0;

    if (lockedUntilMs > now) {
      const retryAfterSeconds = Math.ceil((lockedUntilMs - now) / 1000);
      return {
        ok: false,
        error: `Locked after too many attempts. Retry in ${retryAfterSeconds}s.`,
        retryAfterSeconds,
        attemptsRemaining: 0,
      };
    }

    const ok = await verifyMpinPbkdf2(pin, existingHash);
    if (!ok) {
      const prevAttempts = Number(data.failedAttempts ?? 0) || 0;
      const nextAttempts = prevAttempts + 1;
      const remaining = Math.max(0, MAX_CLOUD_MPIN_ATTEMPTS - nextAttempts);
      if (nextAttempts >= MAX_CLOUD_MPIN_ATTEMPTS) {
        const lockMs = Math.min(MAX_CLOUD_LOCKOUT_MS, BASE_CLOUD_LOCKOUT_MS * 2);
        const retryAfterSeconds = Math.ceil(lockMs / 1000);
        await updateDoc(lockRef, {
          uid: user.uid,
          mpinHash: existingHash,
          failedAttempts: 0,
          lockedUntilMs: now + lockMs,
          updatedAt: serverTimestamp(),
        });
        return {
          ok: false,
          error: `Maximum attempts reached. Locked for ${retryAfterSeconds}s.`,
          retryAfterSeconds,
          attemptsRemaining: 0,
        };
      }
      await updateDoc(lockRef, {
        uid: user.uid,
        mpinHash: existingHash,
        failedAttempts: nextAttempts,
        lockedUntilMs: 0,
        updatedAt: serverTimestamp(),
      });
      return {
        ok: false,
        error: `Incorrect MPIN. ${remaining} attempt${remaining === 1 ? '' : 's'} remaining.`,
        attemptsRemaining: remaining,
      };
    }

    await updateDoc(lockRef, {
      uid: user.uid,
      mpinHash: existingHash,
      failedAttempts: 0,
      lockedUntilMs: 0,
      updatedAt: serverTimestamp(),
    });
    return { ok: true };
  } catch (error) {
    handleFirestoreError(error, OperationType.GET, lockPath);
  }
}

export async function ensureAndLoadUserProfile(
  language: 'en' | 'hi'
): Promise<
  Partial<UserProfile> & {
    language?: 'en' | 'hi';
    role?: string;
    hasPassword?: boolean;
    hasMpin?: boolean;
  }
> {
  const user = auth.currentUser;
  if (!user) return {};
  const path = `users/${user.uid}`;
  try {
    const ref = doc(db, 'users', user.uid);
    const snap = await getDoc(ref);
    if (snap.exists()) {
      const data = snap.data();
      return {
        fullName: data.fullName ? String(data.fullName) : user.displayName || 'Citizen',
        email: data.email ? String(data.email) : user.email || '',
        phone: data.phoneMasked ? String(data.phoneMasked) : user.phoneNumber || '',
        city: data.city ? String(data.city) : '',
        state: data.state ? String(data.state) : '',
        avatarUrl: data.avatarUrl ? String(data.avatarUrl) : user.photoURL || '',
        language: data.language === 'hi' ? 'hi' : 'en',
        role: data.role ? String(data.role) : 'customer',
        hasPassword:
          Boolean(data.hasPassword) ||
          user.providerData.some((p) => p.providerId === 'password'),
        hasMpin: Boolean(data.hasMpin),
      };
    }
    if (user.email) {
      const safeAvatar = (user.photoURL || '').length <= 65000 ? user.photoURL || '' : '';
      await setDoc(ref, {
        uid: user.uid,
        fullName: clampStr(user.displayName || 'Citizen', 120),
        email: clampStr(user.email, 180),
        phoneMasked: clampStr(user.phoneNumber || '', 32),
        city: '',
        state: '',
        avatarUrl: safeAvatar,
        language,
        role: 'customer',
        createdAt: serverTimestamp(),
        updatedAt: serverTimestamp(),
      });
    }
    return {
      fullName: user.displayName || 'Citizen',
      email: user.email || '',
      phone: user.phoneNumber || '',
      city: '',
      state: '',
      avatarUrl: user.photoURL || '',
      language,
      role: 'customer',
    };
  } catch (error) {
    handleFirestoreError(error, OperationType.GET, path);
  }
}

export async function syncUserProfileToFirestore(
  profile: UserProfile,
  language: 'en' | 'hi'
): Promise<void> {
  const user = auth.currentUser;
  if (!user) return;

  const path = `users/${user.uid}`;
  const rawAvatar = profile.avatarUrl ?? '';
  const safeAvatar = rawAvatar.length <= 65000 ? rawAvatar : '';

  try {
    const ref = doc(db, 'users', user.uid);
    const snap = await getDoc(ref);
    if (snap.exists()) {
      await updateDoc(ref, {
        fullName: clampStr(profile.fullName || user.displayName || 'Citizen', 120),
        phoneMasked: clampStr(profile.phone, 32),
        city: clampStr(profile.city, 80),
        state: clampStr(profile.state, 80),
        avatarUrl: safeAvatar,
        language,
        updatedAt: serverTimestamp(),
      });
    } else {
      await setDoc(ref, {
        uid: user.uid,
        fullName: clampStr(profile.fullName || user.displayName || 'Citizen', 120),
        email: clampStr(user.email || profile.email, 180),
        phoneMasked: clampStr(profile.phone, 32),
        city: clampStr(profile.city, 80),
        state: clampStr(profile.state, 80),
        avatarUrl: safeAvatar,
        language,
        role: 'customer',
        createdAt: serverTimestamp(),
        updatedAt: serverTimestamp(),
      });
    }
  } catch (error) {
    handleFirestoreError(error, OperationType.WRITE, path);
  }
}

export async function syncVaultDocToFirestore(item: VaultDocument): Promise<void> {
  const user = auth.currentUser;
  if (!user || !user.emailVerified) return;

  const docId = sanitizeId(item.id, 'vault');
  const path = `users/${user.uid}/vault/${docId}`;
  try {
    const ref = doc(db, 'users', user.uid, 'vault', docId);
    const snap = await getDoc(ref);
    const base = {
      id: docId,
      ownerId: user.uid,
      title: clampStr(item.title, 120) || 'Document',
      issuer: clampStr(item.issuer, 120),
      category: item.category || 'Identity',
      maskedValue: clampStr(item.maskedValue, 64) || 'XXXX',
      fileName: clampStr(item.fileName, 180),
      fileSizeBytes: Number.isFinite(item.fileSizeBytes)
        ? Math.max(0, Math.min(Number(item.fileSizeBytes), 10000000))
        : 0,
      mimeType: clampStr(item.mimeType, 100),
      expiresAt: clampStr(item.expiresAt, 32),
      status: item.status,
      updatedAt: serverTimestamp(),
    };
    if (snap.exists()) {
      await updateDoc(ref, {
        title: base.title,
        issuer: base.issuer,
        category: base.category,
        maskedValue: base.maskedValue,
        fileName: base.fileName,
        fileSizeBytes: base.fileSizeBytes,
        mimeType: base.mimeType,
        expiresAt: base.expiresAt,
        status: base.status,
        updatedAt: serverTimestamp(),
      });
    } else {
      await setDoc(ref, { ...base, createdAt: serverTimestamp() });
    }
  } catch (error) {
    handleFirestoreError(error, OperationType.WRITE, path);
  }
}

export async function deleteVaultDocFromFirestore(docIdRaw: string): Promise<void> {
  const user = auth.currentUser;
  if (!user || !user.emailVerified) return;

  const docId = sanitizeId(docIdRaw, 'vault');
  const path = `users/${user.uid}/vault/${docId}`;
  try {
    await deleteDoc(doc(db, 'users', user.uid, 'vault', docId));
  } catch (error) {
    handleFirestoreError(error, OperationType.DELETE, path);
  }
}

export async function loadVaultDocsFromFirestore(): Promise<VaultDocument[]> {
  const user = auth.currentUser;
  if (!user) return [];

  const path = `users/${user.uid}/vault`;
  try {
    const q = query(collection(db, path), limit(50));
    const snap = await getDocs(q);
    return snap.docs.map((d) => {
      const data = d.data();
      return {
        id: String(data.id ?? d.id),
        title: String(data.title ?? 'Document'),
        issuer: String(data.issuer ?? ''),
        category: data.category ?? 'Identity',
        maskedValue: String(data.maskedValue ?? 'XXXX'),
        rawPreviewValue: String(data.maskedValue ?? 'XXXX'),
        fileName: data.fileName ? String(data.fileName) : undefined,
        fileSizeBytes:
          typeof data.fileSizeBytes === 'number' ? data.fileSizeBytes : undefined,
        mimeType: data.mimeType ? String(data.mimeType) : undefined,
        expiresAt: data.expiresAt ? String(data.expiresAt) : undefined,
        status: data.status ?? 'Verified',
        updatedAt: formatDisplayDate(timestampToIso(data.updatedAt)),
      } as VaultDocument;
    });
  } catch (error) {
    handleFirestoreError(error, OperationType.LIST, path);
  }
}

export async function syncApplicationToFirestore(
  app: ApplicationRecord
): Promise<ApplicationRecord | null> {
  const user = auth.currentUser;
  if (!user) return null;

  const appId = sanitizeId(app.id, 'AVL');
  const path = `applications/${appId}`;
  let actualKeys: string[] = [];
  const checkFails: string[] = [];
  try {
    // Ensure fresh Firebase ID token; do NOT call getDoc on a brand-new ID because
    // allow get checks resource.data.ownerId which rejects non-existent documents.
    await user.getIdToken().catch(() => undefined);
    const ref = doc(db, 'applications', appId);
    const govtFee = Number.isFinite(app.govtFee) ? Math.max(0, app.govtFee) : 0;
    const serviceFee = Number.isFinite(app.serviceFee) ? Math.max(0, app.serviceFee) : 0;
    const gstAmount = Number.isFinite(app.gstAmount) ? Math.max(0, app.gstAmount) : 0;
    const totalAmount = govtFee + serviceFee + gstAmount;
    const safeDocs = sanitizeDocsForFirestore(app.documents);
    const submittedAt =
      clampStr(app.submittedAt, 64) ||
      new Date().toLocaleDateString('en-IN', {
        day: '2-digit',
        month: 'short',
        year: 'numeric',
      });

    const docPayload: Record<string, unknown> = {
      id: appId,
      ownerId: user.uid,
      serviceId: sanitizeId(app.serviceId, 'svc'),
      serviceTitle: clampStr(app.serviceTitle, 140) || 'Citizen Service',
      categoryLabel: clampStr(app.categoryLabel, 80) || 'Services',
      applicantName: clampStr(app.applicantName, 120) || 'Applicant',
      mobileMasked: clampStr(app.mobileMasked, 32),
      email: clampStr(app.email || user.email || '', 180),
      stateCity: clampStr(app.stateCity, 120),
      idReferenceMasked: clampStr(app.idReferenceMasked, 64),
      govtFee,
      serviceFee,
      gstAmount,
      totalAmount,
      status: 'Submitted',
      paymentStatus: app.paymentStatus ?? 'sandbox_confirmed',
      paymentMode: clampStr(app.paymentMode || 'Sandbox (₹0 Charged)', 120),
      upiRefMasked: clampStr(app.upiRefMasked, 64),
      assignedTo: clampStr(app.assignedTo || 'Unassigned', 120),
      assignedTeamType: clampStr(app.assignedTeamType || 'Internal Ops', 80),
      notes: clampStr(app.notes, 600),
      submittedAt,
      documents: safeDocs,
      escalated: false,
      createdAt: serverTimestamp(),
      updatedAt: serverTimestamp(),
    };

    if (app.panServiceType) docPayload.panServiceType = app.panServiceType;
    if (app.panFormType) docPayload.panFormType = app.panFormType;
    if (app.panApplicantType) docPayload.panApplicantType = app.panApplicantType;
    if (app.panCategory) docPayload.panCategory = clampStr(app.panCategory, 64);
    if (app.panProcessingMethod) docPayload.panProcessingMethod = app.panProcessingMethod;
    if (app.panDispatchMode) docPayload.panDispatchMode = app.panDispatchMode;
    if (app.panAckNumber) docPayload.panAckNumber = clampStr(app.panAckNumber, 64);
    const panDetailsJson = serializePanDetails(app.panDetails);
    if (panDetailsJson) docPayload.panDetailsJson = panDetailsJson;

    if (app.serviceModule) docPayload.serviceModule = sanitizeId(app.serviceModule, 'svc');
    if (app.serviceOption) docPayload.serviceOption = clampStr(app.serviceOption, 80);
    if (app.serviceRoute) docPayload.serviceRoute = app.serviceRoute;
    if (app.officialRefNumber) docPayload.officialRefNumber = clampStr(app.officialRefNumber, 80);
    if (app.appointmentDetails) docPayload.appointmentDetails = clampStr(app.appointmentDetails, 300);
    const serviceDetailsJson = serializeServiceDetails(app.serviceDetails);
    if (serviceDetailsJson) docPayload.serviceDetailsJson = serviceDetailsJson;

    actualKeys = Object.keys(docPayload);
    if (!/^[a-zA-Z0-9_-]{1,64}$/.test(String(docPayload.id))) checkFails.push('id');
    if (!/^[a-zA-Z0-9_-]{1,128}$/.test(String(docPayload.ownerId))) checkFails.push('ownerId');
    if (!/^[a-zA-Z0-9_-]{1,80}$/.test(String(docPayload.serviceId))) checkFails.push('serviceId');
    if (String(docPayload.serviceTitle).length < 1 || String(docPayload.serviceTitle).length > 140) checkFails.push('serviceTitle');
    if (String(docPayload.categoryLabel).length < 1 || String(docPayload.categoryLabel).length > 80) checkFails.push('categoryLabel');
    if (String(docPayload.applicantName).length < 1 || String(docPayload.applicantName).length > 120) checkFails.push('applicantName');
    if (typeof govtFee !== 'number' || !Number.isFinite(govtFee) || govtFee < 0) checkFails.push('govtFee');
    if (typeof serviceFee !== 'number' || !Number.isFinite(serviceFee) || serviceFee < 0) checkFails.push('serviceFee');
    if (typeof gstAmount !== 'number' || !Number.isFinite(gstAmount) || gstAmount < 0) checkFails.push('gstAmount');
    if (typeof totalAmount !== 'number' || !Number.isFinite(totalAmount) || totalAmount < 0) checkFails.push('totalAmount');
    if (String(docPayload.notes).length > 600) checkFails.push('notes');
    if (docPayload.serviceDetailsJson && String(docPayload.serviceDetailsJson).length > 10000) checkFails.push('serviceDetailsJson');
    if (safeDocs.length > 15) checkFails.push('documents');
    if (docPayload.serviceRoute && !['self_service', 'assisted', 'centre_visit', 'partner'].includes(String(docPayload.serviceRoute))) checkFails.push('serviceRoute');
    if (docPayload.serviceModule && !/^[a-zA-Z0-9_-]{1,64}$/.test(String(docPayload.serviceModule))) checkFails.push('serviceModule');
    if (['verified', 'successful', 'refund_completed'].includes(String(docPayload.paymentStatus))) checkFails.push('paymentStatus_verified');

    await setDoc(ref, docPayload);

    return {
      ...app,
      id: appId,
      ownerId: user.uid,
      govtFee,
      serviceFee,
      gstAmount,
      totalAmount,
      status: 'Submitted',
      submittedAt,
      documents: safeDocs,
      escalated: false,
    };
  } catch (error) {
    const diag = {
      code: (error && typeof error === 'object' && 'code' in error) ? String((error as { code?: unknown }).code) : 'unknown',
      keysCount: actualKeys.length,
      checkFails,
      fees: {
        govt: Number.isFinite(app.govtFee) ? Math.max(0, app.govtFee) : -1,
        svc: Number.isFinite(app.serviceFee) ? Math.max(0, app.serviceFee) : -1,
        gst: Number.isFinite(app.gstAmount) ? Math.max(0, app.gstAmount) : -1,
      },
      paymentStatus: app.paymentStatus ?? 'sandbox_confirmed',
      route: app.serviceRoute ?? null,
      emailVerified: user.emailVerified,
      hasEmail: Boolean(user.email),
    };
    console.error('Firestore Create Diag:', JSON.stringify(diag));
    handleFirestoreError(error, OperationType.CREATE, path);
  }
}

export interface PanDraftCloudRecord {
  id: string;
  serviceType: PanServiceType;
  formType: PanFormType;
  applicantType: PanApplicantType;
  category: string;
  step: number;
  draftJson: string;
  updatedAtIso: string;
}

export async function savePanDraftToFirestore(input: {
  id: string;
  serviceType: PanServiceType;
  formType: PanFormType;
  applicantType: PanApplicantType;
  category: string;
  step: number;
  draftJson: string;
}): Promise<void> {
  const user = auth.currentUser;
  if (!user) return;
  const draftId = sanitizeId(input.id, 'pan-draft');
  const path = `users/${user.uid}/drafts/${draftId}`;
  const safeJson = input.draftJson.length <= 11900 ? input.draftJson : input.draftJson.slice(0, 11900);
  try {
    await setDoc(doc(db, 'users', user.uid, 'drafts', draftId), {
      id: draftId,
      ownerId: user.uid,
      serviceType: input.serviceType,
      formType: input.formType,
      applicantType: input.applicantType,
      category: clampStr(input.category || 'Individual', 64),
      step: Math.max(0, Math.min(6, Math.round(input.step))),
      draftJson: safeJson,
      updatedAt: serverTimestamp(),
    });
  } catch {
    // Non-blocking cloud draft sync (localStorage copy remains preserved)
  }
}

export async function loadPanDraftsFromFirestore(): Promise<PanDraftCloudRecord[]> {
  const user = auth.currentUser;
  if (!user) return [];
  const path = `users/${user.uid}/drafts`;
  try {
    const snap = await getDocs(query(collection(db, path), limit(15)));
    return snap.docs
      .map((d) => {
        const data = d.data();
        return {
          id: String(data.id ?? d.id),
          serviceType: (data.serviceType ?? 'new') as PanServiceType,
          formType: (data.formType ?? '49A') as PanFormType,
          applicantType: (data.applicantType ?? 'indian_citizen') as PanApplicantType,
          category: String(data.category ?? 'Individual'),
          step: Number(data.step ?? 0) || 0,
          draftJson: String(data.draftJson ?? '{}'),
          updatedAtIso: timestampToIso(data.updatedAt),
        };
      })
      .sort((a, b) => Date.parse(b.updatedAtIso) - Date.parse(a.updatedAtIso));
  } catch {
    return [];
  }
}

export async function deletePanDraftFromFirestore(draftIdRaw: string): Promise<void> {
  const user = auth.currentUser;
  if (!user) return;
  const draftId = sanitizeId(draftIdRaw, 'pan-draft');
  try {
    await deleteDoc(doc(db, 'users', user.uid, 'drafts', draftId));
  } catch {
    // non-blocking cleanup
  }
}

export interface ServiceDraftCloudRecord {
  id: string;
  serviceModule: ServiceModuleId;
  serviceId: string;
  optionId: string;
  optionLabel?: string;
  step: number;
  draftJson: string;
  updatedAtIso: string;
}

export async function saveServiceDraftToFirestore(input: {
  id: string;
  serviceModule: ServiceModuleId;
  serviceId: string;
  optionId: string;
  optionLabel?: string;
  step: number;
  draftJson: string;
}): Promise<void> {
  const user = auth.currentUser;
  if (!user) return;
  const draftId = sanitizeId(input.id, 'svc-draft');
  const safeJson = input.draftJson.length <= 15900 ? input.draftJson : input.draftJson.slice(0, 15900);
  try {
    await setDoc(doc(db, 'users', user.uid, 'serviceDrafts', draftId), {
      id: draftId,
      ownerId: user.uid,
      serviceModule: input.serviceModule,
      serviceId: sanitizeId(input.serviceId, 'svc'),
      optionId: clampStr(input.optionId, 80),
      optionLabel: clampStr(input.optionLabel || '', 120),
      step: Math.max(0, Math.min(7, Math.round(input.step))),
      draftJson: safeJson,
      updatedAt: serverTimestamp(),
    });
  } catch {
    // Non-blocking cloud draft sync (localStorage copy remains preserved)
  }
}

export async function loadServiceDraftsFromFirestore(
  serviceModule?: ServiceModuleId
): Promise<ServiceDraftCloudRecord[]> {
  const user = auth.currentUser;
  if (!user) return [];
  const path = `users/${user.uid}/serviceDrafts`;
  try {
    const snap = await getDocs(query(collection(db, path), limit(25)));
    const all = snap.docs
      .map((d) => {
        const data = d.data();
        return {
          id: String(data.id ?? d.id),
          serviceModule: String(data.serviceModule ?? 'aadhaar') as ServiceModuleId,
          serviceId: String(data.serviceId ?? ''),
          optionId: String(data.optionId ?? ''),
          optionLabel: data.optionLabel ? String(data.optionLabel) : undefined,
          step: Number(data.step ?? 0) || 0,
          draftJson: String(data.draftJson ?? '{}'),
          updatedAtIso: timestampToIso(data.updatedAt),
        };
      })
      .sort((a, b) => Date.parse(b.updatedAtIso) - Date.parse(a.updatedAtIso));
    return serviceModule ? all.filter((d) => d.serviceModule === serviceModule) : all;
  } catch {
    return [];
  }
}

export async function deleteServiceDraftFromFirestore(draftIdRaw: string): Promise<void> {
  const user = auth.currentUser;
  if (!user) return;
  const draftId = sanitizeId(draftIdRaw, 'svc-draft');
  try {
    await deleteDoc(doc(db, 'users', user.uid, 'serviceDrafts', draftId));
  } catch {
    // non-blocking cleanup
  }
}

export async function loadMyApplicationsFromFirestore(): Promise<ApplicationRecord[]> {
  const user = auth.currentUser;
  if (!user) return [];
  const path = 'applications';
  try {
    const q = query(
      collection(db, path),
      where('ownerId', '==', user.uid),
      limit(100)
    );
    const snap = await getDocs(q);
    return snap.docs
      .map((d) => mapDocToApplicationRecord(d.id, d.data()))
      .sort((a, b) => Date.parse(b.createdAtIso || '') - Date.parse(a.createdAtIso || ''));
  } catch (error) {
    handleFirestoreError(error, OperationType.LIST, path);
  }
}

export async function loadAllApplicationsFromFirestore(): Promise<ApplicationRecord[]> {
  const user = auth.currentUser;
  if (!user) return [];
  const path = 'applications';
  try {
    await user.getIdToken().catch(() => undefined);
    const q = query(collection(db, path), limit(200));
    const snap = await getDocs(q);
    return snap.docs
      .map((d) => mapDocToApplicationRecord(d.id, d.data()))
      .sort((a, b) => Date.parse(b.createdAtIso || '') - Date.parse(a.createdAtIso || ''));
  } catch (error) {
    handleFirestoreError(error, OperationType.LIST, path);
  }
}

export function subscribeAllApplicationsFromFirestore(
  onData: (apps: ApplicationRecord[]) => void,
  onError?: (message: string) => void
): Unsubscribe {
  const user = auth.currentUser;
  if (!user) {
    onData([]);
    return () => undefined;
  }
  const path = 'applications';
  const q = query(collection(db, path), limit(200));
  return onSnapshot(
    q,
    (snap) => {
      const list = snap.docs
        .map((d) => mapDocToApplicationRecord(d.id, d.data()))
        .sort((a, b) => Date.parse(b.createdAtIso || '') - Date.parse(a.createdAtIso || ''));
      onData(list);
    },
    (error) => {
      const safeInfo = {
        error: error instanceof Error ? error.message : String(error),
        signedIn: Boolean(auth.currentUser),
        emailVerified: Boolean(auth.currentUser?.emailVerified),
        operationType: OperationType.LIST,
        path,
      };
      console.error('Firestore Error:', JSON.stringify(safeInfo));
      if (onError) {
        const lower = safeInfo.error.toLowerCase();
        if (lower.includes('permission') || lower.includes('insufficient')) {
          onError(
            'Database permission denied while reading applications. Make sure you are signed in with a verified Authorized Google Admin account.'
          );
        } else {
          onError('Could not sync live applications from the database right now.');
        }
      }
    }
  );
}

export async function updateApplicationInFirestore(
  appIdRaw: string,
  patch: Partial<{
    status: ApplicationStatus;
    assignedTo: string;
    assignedTeamType: string;
    assignedPartnerUserId: string;
    paymentStatus: PaymentStatus;
    actionRequiredDocLabel: string;
    payoutStatus: PayoutStatus;
    settledAt: string;
    panAckNumber: string;
    adminRemarks: string;
    correctionRequestNote: string;
    ackDocName: string;
    finalPanDocName: string;
    officialRefNumber: string;
    appointmentDetails: string;
    documents: UploadedDocMeta[];
    panDetails: PanDetailsPayload;
    serviceDetails: Record<string, unknown>;
    notes: string;
  }>
): Promise<void> {
  const user = auth.currentUser;
  if (!user) return;
  const appId = sanitizeId(appIdRaw, 'AVL');
  const path = `applications/${appId}`;
  try {
    const payload: Record<string, unknown> = { updatedAt: serverTimestamp() };
    if (patch.status) payload.status = patch.status;
    if (patch.assignedTo !== undefined) payload.assignedTo = clampStr(patch.assignedTo, 120);
    if (patch.assignedTeamType !== undefined)
      payload.assignedTeamType = clampStr(patch.assignedTeamType, 80);
    if (patch.assignedPartnerUserId !== undefined)
      payload.assignedPartnerUserId = clampStr(patch.assignedPartnerUserId, 128);
    if (patch.paymentStatus) payload.paymentStatus = patch.paymentStatus;
    if (patch.actionRequiredDocLabel !== undefined)
      payload.actionRequiredDocLabel = clampStr(patch.actionRequiredDocLabel, 140);
    if (patch.payoutStatus) payload.payoutStatus = patch.payoutStatus;
    if (patch.settledAt !== undefined) payload.settledAt = clampStr(patch.settledAt, 64);
    if (patch.panAckNumber !== undefined) payload.panAckNumber = clampStr(patch.panAckNumber, 64);
    if (patch.adminRemarks !== undefined) payload.adminRemarks = clampStr(patch.adminRemarks, 1000);
    if (patch.correctionRequestNote !== undefined)
      payload.correctionRequestNote = clampStr(patch.correctionRequestNote, 500);
    if (patch.ackDocName !== undefined) payload.ackDocName = clampStr(patch.ackDocName, 200);
    if (patch.finalPanDocName !== undefined) payload.finalPanDocName = clampStr(patch.finalPanDocName, 200);
    if (patch.officialRefNumber !== undefined)
      payload.officialRefNumber = clampStr(patch.officialRefNumber, 80);
    if (patch.appointmentDetails !== undefined)
      payload.appointmentDetails = clampStr(patch.appointmentDetails, 300);
    if (patch.documents !== undefined) payload.documents = sanitizeDocsForFirestore(patch.documents);
    if (patch.panDetails !== undefined) {
      const json = serializePanDetails(patch.panDetails);
      if (json) payload.panDetailsJson = json;
    }
    if (patch.serviceDetails !== undefined) {
      const json = serializeServiceDetails(patch.serviceDetails);
      if (json) payload.serviceDetailsJson = json;
    }
    if (patch.notes !== undefined) payload.notes = clampStr(patch.notes, 600);

    await updateDoc(doc(db, 'applications', appId), payload);
  } catch (error) {
    handleFirestoreError(error, OperationType.UPDATE, path);
  }
}

export async function resubmitPanApplicationInFirestore(
  appIdRaw: string,
  patch: {
    documents?: UploadedDocMeta[];
    notes?: string;
    panDetails?: PanDetailsPayload;
  }
): Promise<void> {
  const user = auth.currentUser;
  if (!user) return;
  const appId = sanitizeId(appIdRaw, 'AVL');
  const path = `applications/${appId}`;
  try {
    const payload: Record<string, unknown> = {
      status: 'Under Review',
      updatedAt: serverTimestamp(),
    };
    if (patch.documents) payload.documents = sanitizeDocsForFirestore(patch.documents);
    if (patch.notes !== undefined) payload.notes = clampStr(patch.notes, 600);
    if (patch.panDetails) {
      const json = serializePanDetails(patch.panDetails);
      if (json) payload.panDetailsJson = json;
    }
    await updateDoc(doc(db, 'applications', appId), payload);
  } catch (error) {
    handleFirestoreError(error, OperationType.UPDATE, path);
  }
}

export async function escalateApplicationInFirestore(
  appIdRaw: string,
  reason: string
): Promise<void> {
  const user = auth.currentUser;
  if (!user) return;

  const appId = sanitizeId(appIdRaw, 'AVL');
  const path = `applications/${appId}`;
  try {
    const ref = doc(db, 'applications', appId);
    const snap = await getDoc(ref);
    if (!snap.exists()) return;
    await updateDoc(ref, {
      escalated: true,
      escalationReason: clampStr(reason, 300),
      updatedAt: serverTimestamp(),
    });
  } catch (error) {
    handleFirestoreError(error, OperationType.UPDATE, path);
  }
}

export async function syncSupportTicketToFirestore(
  ticket: SupportTicket
): Promise<void> {
  const user = auth.currentUser;
  if (!user || !user.emailVerified) return;

  const ticketId = sanitizeId(ticket.id, 'TKT');
  const path = `tickets/${ticketId}`;
  try {
    await setDoc(doc(db, 'tickets', ticketId), {
      id: ticketId,
      ownerId: user.uid,
      subject: clampStr(ticket.subject, 140),
      category: ticket.category,
      relatedAppId: clampStr(ticket.relatedAppId, 64),
      message: clampStr(ticket.message, 1500),
      status: 'Open',
      createdAt: serverTimestamp(),
      updatedAt: serverTimestamp(),
    });
  } catch (error) {
    handleFirestoreError(error, OperationType.CREATE, path);
  }
}

export async function loadMyFirestoreTickets(): Promise<SupportTicket[]> {
  const user = auth.currentUser;
  if (!user) return [];

  const path = 'tickets';
  try {
    const q = query(
      collection(db, path),
      where('ownerId', '==', user.uid),
      limit(50)
    );
    const snap = await getDocs(q);
    return snap.docs.map((d) => {
      const data = d.data();
      return {
        id: String(data.id ?? d.id),
        ownerId: String(data.ownerId ?? user.uid),
        subject: String(data.subject ?? ''),
        category: data.category ?? 'Other',
        relatedAppId: data.relatedAppId ? String(data.relatedAppId) : undefined,
        message: String(data.message ?? ''),
        status: data.status ?? 'Open',
        adminReply: data.adminReply ? String(data.adminReply) : undefined,
        createdAt: timestampToIso(data.createdAt),
        updatedAt: timestampToIso(data.updatedAt),
      } as SupportTicket;
    });
  } catch (error) {
    handleFirestoreError(error, OperationType.LIST, path);
  }
}

export async function loadAllTicketsFromFirestore(): Promise<SupportTicket[]> {
  const user = auth.currentUser;
  if (!user) return [];
  const path = 'tickets';
  try {
    const q = query(collection(db, path), limit(100));
    const snap = await getDocs(q);
    return snap.docs
      .map((d) => {
        const data = d.data();
        return {
          id: String(data.id ?? d.id),
          ownerId: String(data.ownerId ?? ''),
          subject: String(data.subject ?? ''),
          category: data.category ?? 'Other',
          relatedAppId: data.relatedAppId ? String(data.relatedAppId) : undefined,
          message: String(data.message ?? ''),
          status: data.status ?? 'Open',
          adminReply: data.adminReply ? String(data.adminReply) : undefined,
          createdAt: timestampToIso(data.createdAt),
          updatedAt: timestampToIso(data.updatedAt),
        } as SupportTicket;
      })
      .sort((a, b) => Date.parse(b.updatedAt) - Date.parse(a.updatedAt));
  } catch (error) {
    handleFirestoreError(error, OperationType.LIST, path);
  }
}

export async function updateTicketInFirestore(
  ticketIdRaw: string,
  status: SupportTicketStatus,
  adminReply?: string
): Promise<void> {
  const user = auth.currentUser;
  if (!user || !user.emailVerified) return;
  const ticketId = sanitizeId(ticketIdRaw, 'TKT');
  const path = `tickets/${ticketId}`;
  try {
    const payload: Record<string, unknown> = {
      status,
      updatedAt: serverTimestamp(),
    };
    if (adminReply !== undefined && adminReply.trim()) {
      payload.adminReply = clampStr(adminReply, 600);
    }
    await updateDoc(doc(db, 'tickets', ticketId), payload);
  } catch (error) {
    handleFirestoreError(error, OperationType.UPDATE, path);
  }
}

export async function loadNotificationsFromFirestore(): Promise<NotificationItem[]> {
  const user = auth.currentUser;
  if (!user) return [];
  const path = `users/${user.uid}/notifications`;
  try {
    const q = query(collection(db, path), limit(50));
    const snap = await getDocs(q);
    return snap.docs
      .map((d) => {
        const data = d.data();
        return {
          id: String(data.id ?? d.id),
          kind: (data.kind ?? 'status') as NotificationKind,
          title: String(data.title ?? 'Update'),
          message: String(data.message ?? ''),
          targetScreen: data.targetScreen ?? 'applications',
          audience: 'customer',
          timestamp: timestampToIso(data.createdAt),
          read: Boolean(data.read),
        } as NotificationItem;
      })
      .sort((a, b) => Date.parse(b.timestamp) - Date.parse(a.timestamp));
  } catch (error) {
    handleFirestoreError(error, OperationType.LIST, path);
  }
}

export async function createNotificationInFirestore(
  ownerUid: string,
  payload: {
    id?: string;
    kind: NotificationKind;
    title: string;
    message: string;
    targetScreen: 'home' | 'services' | 'applications' | 'profile' | 'admin' | 'partner' | 'help';
  }
): Promise<void> {
  const user = auth.currentUser;
  if (!user || !ownerUid) return;
  const notifId = sanitizeId(payload.id || `ntf-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`, 'ntf');
  const path = `users/${ownerUid}/notifications/${notifId}`;
  try {
    await setDoc(doc(db, 'users', ownerUid, 'notifications', notifId), {
      id: notifId,
      ownerId: ownerUid,
      kind: payload.kind,
      title: clampStr(payload.title, 140),
      message: clampStr(payload.message, 400),
      targetScreen: payload.targetScreen,
      read: false,
      createdAt: serverTimestamp(),
    });
  } catch (error) {
    handleFirestoreError(error, OperationType.CREATE, path);
  }
}

export async function markNotificationReadInFirestore(notifIdRaw: string): Promise<void> {
  const user = auth.currentUser;
  if (!user) return;
  const notifId = sanitizeId(notifIdRaw, 'ntf');
  const path = `users/${user.uid}/notifications/${notifId}`;
  try {
    await updateDoc(doc(db, 'users', user.uid, 'notifications', notifId), { read: true });
  } catch (error) {
    handleFirestoreError(error, OperationType.UPDATE, path);
  }
}

export async function loadAllUsersForAdmin(): Promise<
  { uid: string; fullName: string; email: string; city: string; role: string }[]
> {
  const user = auth.currentUser;
  if (!user) return [];
  const path = 'users';
  try {
    const snap = await getDocs(query(collection(db, path), limit(100)));
    return snap.docs.map((d) => {
      const data = d.data();
      return {
        uid: String(data.uid ?? d.id),
        fullName: String(data.fullName ?? 'Citizen'),
        email: String(data.email ?? ''),
        city: String(data.city ?? ''),
        role: String(data.role ?? 'customer'),
      };
    });
  } catch (error) {
    handleFirestoreError(error, OperationType.LIST, path);
  }
}

// =========================================================================
// Permanent Firestore persistence for Catalogue, Payments, Payouts, Audit & Partners
// =========================================================================

export async function loadCatalogueFromFirestore(): Promise<Record<string, unknown> | null> {
  const path = 'catalogue/current';
  try {
    const snap = await getDoc(doc(db, 'catalogue', 'current'));
    if (!snap.exists()) return null;
    const raw = snap.data()?.catalogueJson;
    if (typeof raw !== 'string') return null;
    const parsed = JSON.parse(raw) as Record<string, unknown>;
    if (
      parsed &&
      parsed.version === 2 &&
      Array.isArray(parsed.categories) &&
      Array.isArray(parsed.services)
    ) {
      return parsed;
    }
    return null;
  } catch {
    return null;
  }
}

export async function saveCatalogueToFirestore(
  catalogue: Record<string, unknown>
): Promise<boolean> {
  const user = auth.currentUser;
  if (!user) return false;
  const path = 'catalogue/current';
  const serialized = JSON.stringify(catalogue);
  if (serialized.length > 900_000) {
    throw new Error('Catalogue exceeds Firestore document size limit (900 KB).');
  }
  try {
    await setDoc(doc(db, 'catalogue', 'current'), {
      id: 'current',
      version: 2,
      catalogueJson: serialized,
      updatedBy: clampStr(user.email || user.uid, 180),
      updatedAt: serverTimestamp(),
    });
    return true;
  } catch (error) {
    handleFirestoreError(error, OperationType.WRITE, path);
  }
}

export async function resetCatalogueInFirestore(): Promise<void> {
  const user = auth.currentUser;
  if (!user) return;
  const path = 'catalogue/current';
  try {
    await deleteDoc(doc(db, 'catalogue', 'current'));
  } catch (error) {
    handleFirestoreError(error, OperationType.DELETE, path);
  }
}

export async function setPartnerRoleMarkerInFirestore(
  partnerUid: string,
  active: boolean
): Promise<void> {
  const user = auth.currentUser;
  if (!user || !partnerUid) return;
  const path = `partners/${partnerUid}`;
  try {
    await setDoc(doc(db, 'partners', partnerUid), {
      uid: partnerUid,
      active,
    });
  } catch (error) {
    handleFirestoreError(error, OperationType.WRITE, path);
  }
}

export async function recordAuditLogInFirestore(input: {
  action: string;
  targetSummary: string;
  outcome: 'success' | 'blocked' | 'warning';
}): Promise<void> {
  const user = auth.currentUser;
  if (!user) return;
  const logId = `AUD-${Date.now()}-${Math.random().toString(36).slice(2, 6).toUpperCase()}`;
  const path = `auditLogs/${logId}`;
  try {
    await setDoc(doc(db, 'auditLogs', logId), {
      id: logId,
      actorId: user.uid,
      actorLabel: clampStr(user.displayName || user.email || 'Admin', 120),
      action: clampStr(input.action, 64),
      targetSummary: clampStr(input.targetSummary, 240),
      outcome: input.outcome,
      createdAt: serverTimestamp(),
    });
  } catch {
    // Non-blocking audit mirror; server logs also capture admin actions
  }
}

export async function loadMyPaymentsFromFirestore(): Promise<Record<string, unknown>[]> {
  const user = auth.currentUser;
  if (!user) return [];
  const path = 'payments';
  try {
    const q = query(
      collection(db, path),
      where('ownerId', '==', user.uid),
      limit(50)
    );
    const snap = await getDocs(q);
    return snap.docs.map((d) => d.data() as Record<string, unknown>);
  } catch (error) {
    handleFirestoreError(error, OperationType.LIST, path);
  }
}

export async function loadPayoutsForPartnerOrAdminFromFirestore(
  isAdminUser: boolean
): Promise<Record<string, unknown>[]> {
  const user = auth.currentUser;
  if (!user) return [];
  const path = 'payouts';
  try {
    const q = isAdminUser
      ? query(collection(db, path), limit(100))
      : query(collection(db, path), where('partnerId', '==', user.uid), limit(100));
    const snap = await getDocs(q);
    return snap.docs.map((d) => d.data() as Record<string, unknown>);
  } catch (error) {
    handleFirestoreError(error, OperationType.LIST, path);
  }
}
