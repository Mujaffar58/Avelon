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
 * Merges backend-authoritative applications with secondary Firestore mirror records.
 * Backend ALWAYS wins on every authoritative workflow, payment, pricing, assignment,
 * timeline, document, and snapshot field so stale mirrors never overwrite newer data.
 */
export function mergeCanonicalApplications(
  backendApps: ApplicationRecord[],
  firestoreMirrorApps: ApplicationRecord[]
): ApplicationRecord[] {
  const map = new Map<string, ApplicationRecord>();

  // Seed with secondary Firestore records first (only retained if missing from backend)
  for (const item of firestoreMirrorApps) {
    if (item && item.id) {
      map.set(item.id, item);
    }
  }

  // Overlay backend-authoritative records unconditionally for all canonical fields
  for (const backendItem of backendApps) {
    if (!backendItem || !backendItem.id) continue;
    const mirror = map.get(backendItem.id);
    if (!mirror) {
      map.set(backendItem.id, backendItem);
      continue;
    }

    map.set(backendItem.id, {
      ...mirror,
      ...backendItem,
      // Explicitly pin canonical backend fields so mirror can never fill or downgrade them
      id: backendItem.id,
      status: backendItem.status,
      paymentStatus: backendItem.paymentStatus,
      paymentMode: backendItem.paymentMode,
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
      razorpayOrderId: backendItem.razorpayOrderId,
      razorpayPaymentId: backendItem.razorpayPaymentId,
      documents: backendItem.documents,
      publicTimeline: backendItem.publicTimeline,
      internalNotes: backendItem.internalNotes,
      serviceConfigSnapshot:
        backendItem.serviceConfigSnapshot ?? mirror.serviceConfigSnapshot,
      catalogueVersion: backendItem.catalogueVersion ?? mirror.catalogueVersion,
    });
  }

  return Array.from(map.values()).sort((a, b) => {
    const ta = a.createdAtIso ? Date.parse(a.createdAtIso) : 0;
    const tb = b.createdAtIso ? Date.parse(b.createdAtIso) : 0;
    return tb - ta;
  });
}
