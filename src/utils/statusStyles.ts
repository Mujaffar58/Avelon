import { ApplicationStatus, ServiceRouteId } from '../types/avelon';

export const SIMPLE_REQUEST_STATUSES: ApplicationStatus[] = [
  'Submitted',
  'Under Review',
  'Documents Required',
  'Correction Required',
  'Approved for Processing',
  'Processing',
  'Appointment / Visit Required',
  'Submitted to Authority / Partner',
  'Completed',
  'Rejected',
  'Cancelled',
];

export const ALL_LEGACY_AND_CURRENT_STATUSES: ApplicationStatus[] = [
  'Submitted',
  'Submitted to AVELON',
  'Eligibility Review',
  'Payment Pending',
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
];

export const PROGRESS_SEQUENCE_DEFAULT: ApplicationStatus[] = [
  'Submitted',
  'Under Review',
  'Approved for Processing',
  'Processing',
  'Submitted to Authority / Partner',
  'Completed',
];

export const ROUTE_LABELS: Record<ServiceRouteId, { short: string; label: string }> = {
  self_service: { short: 'Fully Online', label: 'Fully Online Service' },
  assisted: { short: 'Assisted Online', label: 'AVELON Assisted Online' },
  centre_visit: { short: 'Visit Required', label: 'Verification / Physical Visit Required' },
  partner: { short: 'Partner Required', label: 'Authorized Partner / Professional Required' },
};

export function getStatusBadgeStyle(status: ApplicationStatus): string {
  switch (status) {
    case 'Completed':
    case 'PAN Allotted':
    case 'Approved / Issued / Updated':
      return 'border-emerald-200 bg-emerald-50 text-emerald-700 dark:border-emerald-800 dark:bg-emerald-950/50 dark:text-emerald-300';
    case 'Submitted to Protean / Authorized Provider':
    case 'Submitted to Authority / Partner':
    case 'Approved for Processing':
    case 'Ready for Official Submission':
    case 'Admin Verified':
      return 'border-blue-200 bg-blue-50 text-blue-700 dark:border-blue-800 dark:bg-blue-950/50 dark:text-blue-300';
    case 'Processing':
    case 'Authority Processing':
    case 'Under Review':
    case 'In Review':
    case 'Assigned':
      return 'border-indigo-200 bg-indigo-50 text-indigo-700 dark:border-indigo-800 dark:bg-indigo-950/50 dark:text-indigo-300';
    case 'Documents Required':
    case 'Correction Required':
    case 'Action Required':
    case 'Appointment / Visit Required':
    case 'Eligibility Review':
    case 'Payment Pending':
      return 'border-amber-300 bg-amber-50 text-amber-800 dark:border-amber-800 dark:bg-amber-950/50 dark:text-amber-300';
    case 'Rejected':
    case 'Cancelled':
      return 'border-rose-300 bg-rose-50 text-rose-700 dark:border-rose-800 dark:bg-rose-950/50 dark:text-rose-300';
    case 'Submitted':
    case 'Submitted to AVELON':
    default:
      return 'border-slate-200 bg-slate-100 text-slate-700 dark:border-slate-700 dark:bg-slate-800 dark:text-slate-300';
  }
}

export function getStatusDescription(status: ApplicationStatus): string {
  switch (status) {
    case 'Submitted':
    case 'Submitted to AVELON':
      return 'Request received by AVELON. Our team will review and contact you shortly.';
    case 'Under Review':
    case 'In Review':
      return 'Our desk is reviewing your request details and guiding next steps.';
    case 'Documents Required':
    case 'Action Required':
      return 'Additional or clearer documents are needed to proceed with your request.';
    case 'Correction Required':
      return 'Please check team remarks and confirm the updated details.';
    case 'Appointment / Visit Required':
      return 'An in-person visit or verification step is required. Check team instructions.';
    case 'Approved for Processing':
    case 'Ready for Official Submission':
      return 'Details verified. Ready for filing through the appropriate channel.';
    case 'Processing':
    case 'Authority Processing':
      return 'Your request is actively being processed by our team or partner.';
    case 'Submitted to Protean / Authorized Provider':
    case 'Submitted to Authority / Partner':
      return 'Filed through the relevant official portal or authorized partner.';
    case 'PAN Allotted':
    case 'Approved / Issued / Updated':
      return 'Approved / allotted. Final document delivery or download is underway.';
    case 'Completed':
      return 'Your request has been completed.';
    case 'Rejected':
      return 'Request could not be completed. Review team remarks for details.';
    case 'Cancelled':
      return 'Request was cancelled.';
    default:
      return 'Request is active in the AVELON workflow.';
  }
}
