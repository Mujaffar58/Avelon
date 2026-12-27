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

const ALLOWED_STUDIO_FIELD_TYPES = new Set([
  'text',
  'textarea',
  'number',
  'date',
  'email',
  'phone',
  'tel',
  'address',
  'select',
  'multi_select',
  'searchable_select',
  'radio',
  'yes_no',
  'checkbox',
  'toggle',
  'pincode',
  'masked_id',
  'file',
  'image',
  'document',
  'section_heading',
  'heading',
  'info',
  'divider',
  'pan',
  'gstin',
  'ifsc',
  'aadhaar_last4',
]);

const ALLOWED_STEP_KINDS = new Set([
  'overview',
  'options',
  'basic_info',
  'custom',
  'documents',
  'payment',
  'review',
  'confirmation',
]);

function isNonNegativeFinite(value: unknown): boolean {
  return value === undefined || value === null || (typeof value === 'number' && Number.isFinite(value) && value >= 0);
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

  const catIds = new Set<string>();
  for (const rawCat of obj.categories) {
    if (!rawCat || typeof rawCat !== 'object' || Array.isArray(rawCat)) {
      return { ok: false, status: 400, error: 'Each category must be a valid object.' };
    }
    const cat = rawCat as Record<string, unknown>;
    const catId = typeof cat.id === 'string' ? cat.id.trim() : '';
    if (!catId) {
      return { ok: false, status: 400, error: 'Every category must have a non-empty id.' };
    }
    if (catIds.has(catId)) {
      return { ok: false, status: 400, error: `Duplicate category id detected: ${catId}.` };
    }
    catIds.add(catId);
  }

  const svcIds = new Set<string>();
  for (const rawSvc of obj.services) {
    if (!rawSvc || typeof rawSvc !== 'object' || Array.isArray(rawSvc)) {
      return { ok: false, status: 400, error: 'Each service must be a valid object.' };
    }
    const svc = rawSvc as Record<string, unknown>;
    const svcId = typeof svc.id === 'string' ? svc.id.trim() : '';
    if (!svcId) {
      return { ok: false, status: 400, error: 'Every service must have a non-empty id.' };
    }
    if (svcIds.has(svcId)) {
      return { ok: false, status: 400, error: `Duplicate service id detected: ${svcId}.` };
    }
    svcIds.add(svcId);

    // Fee checks (service level)
    for (const feeKey of ['govtFee', 'serviceFee', 'consultationFee', 'feeAmount']) {
      if (!isNonNegativeFinite(svc[feeKey])) {
        return {
          ok: false,
          status: 400,
          error: `Service "${svcId}" has an invalid or negative "${feeKey}".`,
        };
      }
    }

    // Extra charges checks
    if (Array.isArray(svc.extraCharges)) {
      const chargeIds = new Set<string>();
      for (const rawCh of svc.extraCharges) {
        if (!rawCh || typeof rawCh !== 'object') continue;
        const ch = rawCh as Record<string, unknown>;
        const cid = typeof ch.id === 'string' ? ch.id.trim() : '';
        if (cid) {
          if (chargeIds.has(cid)) {
            return { ok: false, status: 400, error: `Duplicate extra charge id "${cid}" in service "${svcId}".` };
          }
          chargeIds.add(cid);
        }
        if (!isNonNegativeFinite(ch.amount)) {
          return { ok: false, status: 400, error: `Invalid or negative extra charge amount in service "${svcId}".` };
        }
      }
    }

    // Options checks
    const optIds = new Set<string>();
    if (Array.isArray(svc.options)) {
      for (const rawOpt of svc.options) {
        if (!rawOpt || typeof rawOpt !== 'object') {
          return { ok: false, status: 400, error: `Service "${svcId}" contains an invalid option.` };
        }
        const opt = rawOpt as Record<string, unknown>;
        const oid = typeof opt.id === 'string' ? opt.id.trim() : '';
        if (!oid) {
          return { ok: false, status: 400, error: `Every option in service "${svcId}" must have an id.` };
        }
        if (optIds.has(oid)) {
          return { ok: false, status: 400, error: `Duplicate option id "${oid}" in service "${svcId}".` };
        }
        optIds.add(oid);
        for (const feeKey of ['feeAmount', 'govtFee', 'serviceFee']) {
          if (!isNonNegativeFinite(opt[feeKey])) {
            return {
              ok: false,
              status: 400,
              error: `Option "${oid}" in service "${svcId}" has an invalid or negative "${feeKey}".`,
            };
          }
        }
      }
    }

    // Fields checks + conditional logic references
    const fieldIds = new Set<string>();
    const rawFields = Array.isArray(svc.fields) ? svc.fields : [];
    for (const rawField of rawFields) {
      if (!rawField || typeof rawField !== 'object') {
        return { ok: false, status: 400, error: `Service "${svcId}" contains an invalid field.` };
      }
      const field = rawField as Record<string, unknown>;
      const fid = typeof field.id === 'string' ? field.id.trim() : '';
      if (!fid) {
        return { ok: false, status: 400, error: `Every field in service "${svcId}" must have an id.` };
      }
      if (fieldIds.has(fid)) {
        return { ok: false, status: 400, error: `Duplicate field id "${fid}" in service "${svcId}".` };
      }
      fieldIds.add(fid);
      const ftype = typeof field.type === 'string' ? field.type.trim() : '';
      if (!ALLOWED_STUDIO_FIELD_TYPES.has(ftype)) {
        return {
          ok: false,
          status: 400,
          error: `Unsupported field type "${ftype}" on field "${fid}" in service "${svcId}".`,
        };
      }
    }
    for (const rawField of rawFields) {
      if (!rawField || typeof rawField !== 'object') continue;
      const field = rawField as Record<string, unknown>;
      const depField = typeof field.showWhenFieldId === 'string' ? field.showWhenFieldId.trim() : '';
      if (depField && !fieldIds.has(depField)) {
        return {
          ok: false,
          status: 400,
          error: `Field "${String(field.id)}" in service "${svcId}" references unknown conditional field "${depField}".`,
        };
      }
    }

    // Workflow steps checks (supports both canonical svc.workflow.steps and legacy svc.steps)
    const workflowObj =
      svc.workflow && typeof svc.workflow === 'object' && !Array.isArray(svc.workflow)
        ? (svc.workflow as Record<string, unknown>)
        : null;
    const rawSteps = Array.isArray(workflowObj?.steps)
      ? workflowObj.steps
      : Array.isArray(svc.steps)
        ? svc.steps
        : null;
    if (rawSteps) {
      const stepIds = new Set<string>();
      for (const rawStep of rawSteps) {
        if (!rawStep || typeof rawStep !== 'object') {
          return { ok: false, status: 400, error: `Service "${svcId}" contains an invalid workflow step.` };
        }
        const step = rawStep as Record<string, unknown>;
        const stId = typeof step.id === 'string' ? step.id.trim() : '';
        if (!stId) {
          return { ok: false, status: 400, error: `Every workflow step in service "${svcId}" must have an id.` };
        }
        if (stepIds.has(stId)) {
          return { ok: false, status: 400, error: `Duplicate workflow step id "${stId}" in service "${svcId}".` };
        }
        stepIds.add(stId);
        if (typeof step.kind === 'string' && !ALLOWED_STEP_KINDS.has(step.kind)) {
          return {
            ok: false,
            status: 400,
            error: `Unsupported step kind "${step.kind}" in service "${svcId}".`,
          };
        }
      }
    }
  }

  const sanitized = stripForbiddenKeysDeep(obj) as Record<string, unknown>;
  const serialized = JSON.stringify(sanitized);
  if (serialized.length > MAX_CATALOGUE_BYTES) {
    return { ok: false, status: 413, error: 'Catalogue payload is too large (max 1.5 MB).' };
  }
  return { ok: true, catalogue: sanitized };
}
