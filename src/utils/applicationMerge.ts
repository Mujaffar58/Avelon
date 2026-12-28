import type { ApplicationRecord } from '../types/avelon';

export type SubmissionOutcomeKind =
  | 'backend_failed'
  | 'backend_saved_mirror_failed'
  | 'synced';

export interface SubmissionOutcome {
  kind: SubmissionOutcomeKind;
  syncNotice: string | null;
}

/**
 * Distinguishes the three required submission outcomes:
 * 1) backend failed
 * 2) backend succeeded + secondary Firestore mirror failed
 * 3) both succeeded (or mirror not applicable)
 */
export function classifySubmissionOutcome(params: {
  backendOk: boolean;
  mirrorAttempted: boolean;
  mirrorOk: boolean;
  requestId?: string;
}): SubmissionOutcome {
  if (!params.backendOk) {
    return { kind: 'backend_failed', syncNotice: null };
  }
  if (params.mirrorAttempted && !params.mirrorOk) {
    return {
      kind: 'backend_saved_mirror_failed',
      syncNotice: `Your request${params.requestId ? ` (${params.requestId})` : ''} is saved securely on AVELON servers. Secondary cloud sync is temporarily delayed and will catch up automatically.`,
    };
  }
  return { kind: 'synced', syncNotice: null };
}

/**
 * Explicit canonical field policy for Admin & Customer queue merging.
 * Backend values ALWAYS win over secondary Firestore mirrors on every operational field.
 */
export const CANONICAL_BACKEND_WIN_FIELDS = [
  'id',
  'status',
  'paymentStatus',
  'paymentMode',
  'upiRefMasked',
  'govtFee',
  'serviceFee',
  'gstAmount',
  'totalAmount',
  'requestMode',
  'standardBaseFee',
  'selectedBaseFee',
  'currency',
  'feeCalculationVersion',
  'calculatedAtIso',
  'assignedTo',
  'assignedTeamType',
  'assignedPartnerUserId',
  'assignmentHistory',
  'contactConsent',
  'hasRevealableContact',
  'razorpayOrderId',
  'razorpayPaymentId',
  'documents',
  'publicTimeline',
  'internalNotes',
  'actionRequiredDocLabel',
  'correctionRequestNote',
  'adminRemarks',
  'panAckNumber',
  'ackDocName',
  'finalPanDocName',
  'officialRefNumber',
  'appointmentDetails',
  'escalated',
  'escalationReason',
  'payoutStatus',
  'settledAt',
  'submittedAt',
  'updatedAt',
  'updatedAtMs',
  'createdAtIso',
  'createdAtMs',
  'docVersion',
  'serviceConfigSnapshot',
  'catalogueVersion',
] as const;

export interface MergeCanonicalOptions {
  /** IDs confirmed deleted by backend tombstones; stale mirrors must never resurrect them. */
  deletedIds?: ReadonlySet<string> | string[];
}

/**
 * Merges backend-authoritative applications with secondary Firestore mirror records.
 * Backend ALWAYS wins on every authoritative workflow, payment, pricing, assignment,
 * consent, timeline, document, timestamp, and snapshot field so stale mirrors never overwrite newer data.
 */
export function mergeCanonicalApplications(
  backendApps: ApplicationRecord[],
  firestoreMirrorApps: ApplicationRecord[],
  options?: MergeCanonicalOptions
): ApplicationRecord[] {
  const deletedSet =
    options?.deletedIds instanceof Set
      ? options.deletedIds
      : new Set(options?.deletedIds || []);
  const map = new Map<string, ApplicationRecord>();

  // Seed with secondary Firestore records first (only retained if missing from backend AND not deleted)
  for (const item of firestoreMirrorApps) {
    if (!item || !item.id) continue;
    if (deletedSet.has(item.id)) continue;
    map.set(item.id, item);
  }

  // Overlay backend-authoritative records unconditionally for all canonical fields
  for (const backendItem of backendApps) {
    if (!backendItem || !backendItem.id) continue;
    if (deletedSet.has(backendItem.id)) continue;
    const mirror = map.get(backendItem.id);
    if (!mirror) {
      map.set(backendItem.id, backendItem);
      continue;
    }

    map.set(backendItem.id, {
      ...mirror,
      ...backendItem,
      // Explicitly pin canonical backend fields so mirror can never downgrade or resurrect them
      id: backendItem.id,
      status: backendItem.status,
      paymentStatus: backendItem.paymentStatus,
      paymentMode: backendItem.paymentMode,
      upiRefMasked: backendItem.upiRefMasked,
      govtFee: backendItem.govtFee,
      serviceFee: backendItem.serviceFee,
      gstAmount: backendItem.gstAmount,
      totalAmount: backendItem.totalAmount,
      requestMode: backendItem.requestMode ?? mirror.requestMode,
      standardBaseFee: backendItem.standardBaseFee ?? mirror.standardBaseFee,
      selectedBaseFee: backendItem.selectedBaseFee ?? mirror.selectedBaseFee,
      currency: backendItem.currency ?? mirror.currency,
      feeCalculationVersion:
        backendItem.feeCalculationVersion ?? mirror.feeCalculationVersion,
      calculatedAtIso: backendItem.calculatedAtIso ?? mirror.calculatedAtIso,
      assignedTo: backendItem.assignedTo,
      assignedTeamType: backendItem.assignedTeamType,
      assignedPartnerUserId: backendItem.assignedPartnerUserId,
      assignmentHistory: backendItem.assignmentHistory,
      contactConsent: backendItem.contactConsent,
      hasRevealableContact: backendItem.hasRevealableContact,
      razorpayOrderId: backendItem.razorpayOrderId,
      razorpayPaymentId: backendItem.razorpayPaymentId,
      documents: backendItem.documents,
      publicTimeline: backendItem.publicTimeline,
      internalNotes: backendItem.internalNotes,
      actionRequiredDocLabel: backendItem.actionRequiredDocLabel,
      correctionRequestNote: backendItem.correctionRequestNote,
      adminRemarks: backendItem.adminRemarks,
      panAckNumber: backendItem.panAckNumber,
      ackDocName: backendItem.ackDocName,
      finalPanDocName: backendItem.finalPanDocName,
      officialRefNumber: backendItem.officialRefNumber,
      appointmentDetails: backendItem.appointmentDetails,
      escalated: backendItem.escalated,
      escalationReason: backendItem.escalationReason,
      payoutStatus: backendItem.payoutStatus,
      settledAt: backendItem.settledAt,
      submittedAt: backendItem.submittedAt,
      updatedAt: backendItem.updatedAt,
      updatedAtMs: backendItem.updatedAtMs,
      createdAtIso: backendItem.createdAtIso ?? mirror.createdAtIso,
      createdAtMs: backendItem.createdAtMs ?? mirror.createdAtMs,
      docVersion: backendItem.docVersion,
      serviceConfigSnapshot:
        backendItem.serviceConfigSnapshot ?? mirror.serviceConfigSnapshot,
      catalogueVersion: backendItem.catalogueVersion ?? mirror.catalogueVersion,
    });
  }

  return Array.from(map.values()).sort((a, b) => {
    const ta = a.createdAtMs ?? (a.createdAtIso ? Date.parse(a.createdAtIso) : 0);
    const tb = b.createdAtMs ?? (b.createdAtIso ? Date.parse(b.createdAtIso) : 0);
    return tb - ta;
  });
}
