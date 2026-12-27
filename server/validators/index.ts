import { ALLOWED_DOC_MIMES, MAX_CATALOGUE_BYTES } from '../config/env.js';
import type { WorkflowStatus } from '../types/index.js';

export const VALID_EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
export const VALID_ID_RE = /^[a-zA-Z0-9_-]{1,128}$/;
export const SERVICE_MODULE_RE = /^[a-zA-Z0-9_-]{2,64}$/;

export const VALID_WORKFLOW_STATUSES = new Set<WorkflowStatus>([
  'Draft',
  'Eligibility Review',
  'Payment Pending',
  'Submitted',
  'Submitted to AVELON',
  'Under Review',
  'Documents Required',
  'Correction Required',
  'Ready for Official Submission',
  'Approved for Processing',
  'Processing',
  'Submitted to Protean / Authorized Provider',
  'Submitted to Authority / Partner',
  'Appointment / Visit Required',
  'Authority Processing',
  'PAN Allotted',
  'Approved / Issued / Updated',
  'Completed',
  'Rejected',
  'Cancelled',
  'Refund Pending',
  'Refunded',
  'Admin Verified',
  'Assigned',
  'In Review',
  'Action Required',
]);

export const VALID_SERVICE_ROUTES = new Set([
  'self_service',
  'assisted',
  'centre_visit',
  'partner',
]);

export const VALID_TICKET_CATEGORIES = new Set([
  'Application',
  'Payment',
  'Document Vault',
  'Account',
  'Other',
]);

const FORBIDDEN_SERVICE_KEYS = new Set([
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

export function isValidId(value: unknown): value is string {
  return typeof value === 'string' && VALID_ID_RE.test(value);
}

export function isValidEmail(value: unknown): value is string {
  return typeof value === 'string' && value.length <= 180 && VALID_EMAIL_RE.test(value.trim());
}

export function isValidServiceModule(value: unknown): value is string {
  return typeof value === 'string' && SERVICE_MODULE_RE.test(value);
}

export function normalizeDocMime(rawMime: unknown, fileName: string): string {
  const candidate = typeof rawMime === 'string' ? rawMime.trim().toLowerCase() : '';
  if (ALLOWED_DOC_MIMES.has(candidate)) return candidate;
  const lower = fileName.toLowerCase();
  if (lower.endsWith('.pdf')) return 'application/pdf';
  if (lower.endsWith('.jpg') || lower.endsWith('.jpeg')) return 'image/jpeg';
  if (lower.endsWith('.png')) return 'image/png';
  return 'application/pdf';
}

export function verifyFileMagicBytes(buf: Buffer, mimeType: string): boolean {
  if (buf.length < 4) return false;
  if (mimeType === 'application/pdf') {
    return buf.subarray(0, 4).toString('ascii') === '%PDF';
  }
  if (mimeType === 'image/jpeg') {
    return buf[0] === 0xff && buf[1] === 0xd8 && buf[2] === 0xff;
  }
  if (mimeType === 'image/png') {
    return (
      buf.length >= 8 &&
      buf[0] === 0x89 &&
      buf[1] === 0x50 &&
      buf[2] === 0x4e &&
      buf[3] === 0x47
    );
  }
  return false;
}

export function sanitizeDownloadFilename(raw: string, mimeType: string): string {
  const cleaned = raw
    .replace(/[/\\:*?"<>|\r\n]+/g, '_')
    .replace(/\.{2,}/g, '.')
    .trim()
    .slice(0, 100);
  const ext =
    mimeType === 'application/pdf' ? '.pdf' : mimeType === 'image/png' ? '.png' : '.jpg';
  if (!cleaned) return `avelon-document${ext}`;
  return cleaned.toLowerCase().endsWith(ext) ? cleaned : `${cleaned}${ext}`;
}

export function sanitizeIncomingPanDetails(raw: unknown): Record<string, unknown> | undefined {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return undefined;
  try {
    const src = raw as Record<string, unknown>;
    const clean: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(src)) {
      if (FORBIDDEN_SERVICE_KEYS.has(k.toLowerCase())) continue;
      if (k === 'aadhaarLast4' && typeof v === 'string') {
        clean[k] = v.replace(/\D/g, '').slice(-4);
      } else if (typeof v === 'string') {
        clean[k] = v.slice(0, 500);
      } else if (typeof v === 'number' || typeof v === 'boolean') {
        clean[k] = v;
      } else if (Array.isArray(v)) {
        clean[k] = v.slice(0, 20).map((item) => (typeof item === 'string' ? item.slice(0, 120) : item));
      }
    }
    const serialized = JSON.stringify(clean);
    return serialized.length <= 8000 ? clean : undefined;
  } catch {
    return undefined;
  }
}

export function sanitizeIncomingServiceDetails(raw: unknown): Record<string, unknown> | undefined {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return undefined;
  try {
    const clean: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(raw as Record<string, unknown>)) {
      if (FORBIDDEN_SERVICE_KEYS.has(k.toLowerCase())) continue;
      if (k === 'aadhaarLast4' && typeof v === 'string') {
        clean[k] = v.replace(/\D/g, '').slice(-4);
        continue;
      }
      if (typeof v === 'string') {
        clean[k] = v.slice(0, 600);
      } else if (typeof v === 'number' || typeof v === 'boolean') {
        clean[k] = v;
      } else if (Array.isArray(v)) {
        clean[k] = v
          .slice(0, 20)
          .map((item) => (typeof item === 'string' ? item.slice(0, 120) : item));
      } else if (v && typeof v === 'object') {
        const nested: Record<string, unknown> = {};
        for (const [nk, nv] of Object.entries(v as Record<string, unknown>)) {
          if (FORBIDDEN_SERVICE_KEYS.has(nk.toLowerCase())) continue;
          if (typeof nv === 'string') nested[nk] = nv.slice(0, 400);
          else if (typeof nv === 'number' || typeof nv === 'boolean') nested[nk] = nv;
          else if (Array.isArray(nv)) nested[nk] = nv.slice(0, 15);
        }
        clean[k] = nested;
      }
    }
    const serialized = JSON.stringify(clean);
    return serialized.length <= 12000 ? clean : undefined;
  } catch {
    return undefined;
  }
}

function stripForbiddenKeysDeep(value: unknown, depth = 0): unknown {
  if (depth > 8 || value === null || typeof value !== 'object') return value;
  if (Array.isArray(value)) {
    return value.map((item) => stripForbiddenKeysDeep(item, depth + 1));
  }
  const out: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(value as Record<string, unknown>)) {
    if (FORBIDDEN_SERVICE_KEYS.has(k.toLowerCase())) continue;
    out[k] = stripForbiddenKeysDeep(v, depth + 1);
  }
  return out;
}

export function validateCataloguePayload(incoming: unknown): {
  ok: true;
  catalogue: Record<string, unknown>;
} | { ok: false; status: number; error: string } {
  if (!incoming || typeof incoming !== 'object' || Array.isArray(incoming)) {
    return { ok: false, status: 400, error: 'Missing valid catalogue payload.' };
  }
  const obj = incoming as Record<string, unknown>;
  if (obj.version !== 2) {
    return { ok: false, status: 400, error: 'Catalogue version must be 2.' };
  }
  if (!Array.isArray(obj.categories) || !Array.isArray(obj.services)) {
    return { ok: false, status: 400, error: 'Catalogue must include categories and services arrays.' };
  }
  if (obj.categories.length === 0 || obj.services.length === 0) {
    return { ok: false, status: 400, error: 'Catalogue cannot be empty.' };
  }
  if (obj.categories.length > 200 || obj.services.length > 500) {
    return { ok: false, status: 400, error: 'Catalogue exceeds maximum allowed item counts.' };
  }
  const sanitized = stripForbiddenKeysDeep(obj) as Record<string, unknown>;
  const serialized = JSON.stringify(sanitized);
  if (serialized.length > MAX_CATALOGUE_BYTES) {
    return { ok: false, status: 413, error: 'Catalogue payload is too large (max 1.5 MB).' };
  }
  return { ok: true, catalogue: sanitized };
}
