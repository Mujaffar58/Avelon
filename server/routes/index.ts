import { Router, type NextFunction, type Request, type Response } from 'express';
import {
  handleAdminAnalytics,
  handleAdminAssignTicket,
  handleAdminAudit,
  handleAdminAuditEvent,
  handleAdminBroadcast,
  handleAdminListPartners,
  handleAdminListTickets,
  handleAdminPartnerDecision,
  handleAdminPersistenceDiagnostics,
  handleAdminUpdateTicketStatus,
  handleCreateTicket,
  handleListNotifications,
  handleListTickets,
  handleMarkAllNotificationsRead,
  handleMarkNotificationRead,
  handlePartnerPayouts,
  handlePostAdminTicketMessage,
  handlePostCustomerTicketMessage,
  handleSettlePayout,
  handleUpdateCommissionRate,
} from '../controllers/adminController.js';
import {
  createInternalNoteHandler,
  createTeamRemarkHandler,
  createTeamStatusHandler,
  handleAdminAssignApplication,
  handleAdminListApplications,
  handleAdminPanDetails,
  handleAdminVerifyManualPayment,
  handleEscalateApplication,
  handleGetMessages,
  handleMyApplications,
  handlePartnerListApplications,
  handlePostMessage,
  handlePreviewApplications,
  handleResubmitDocument,
  handleRevealContact,
  handleSubmitApplication,
  handleSyncApplications,
  handleUpdateContactConsent,
} from '../controllers/applicationController.js';
import {
  handleAdminClaim,
  handleAdminForceLogout,
  handleAdminPasscodeLogin,
  handleAdminStatus,
  handleForgotPassword,
  handleGetProfile,
  handleListSessions,
  handleLogin,
  handleLogout,
  handleMe,
  handleMpinSetup,
  handleMpinVerify,
  handlePartnerApply,
  handlePrivacyCancelDeletion,
  handlePrivacyDeleteRequest,
  handlePrivacyExport,
  handlePublicSupportConfig,
  handleRegister,
  handleResetPassword,
  handleRevokeOtherSessions,
  handleRevokeSession,
  handleUpdateProfile,
} from '../controllers/authController.js';
import {
  handleDiscardCatalogueDraft,
  handleGetActiveCatalogueSummary,
  handleGetCatalogue,
  handleGetCatalogueDraft,
  handleListCatalogueVersions,
  handlePublishCatalogueDraft,
  handleResetAdminCatalogue,
  handleRestoreCatalogueVersion,
  handleSaveAdminCatalogue,
  handleSaveCatalogueDraft,
} from '../controllers/catalogueController.js';
import {
  handleAdminInitiateRefund,
  handleAdminListPayments,
  handleAdminReconcileRefund,
  handleCreateOrder,
  handlePaymentConfig,
  handlePaymentReceipt,
  handlePaymentWebhook,
  handleVerifyPayment,
} from '../controllers/paymentController.js';
import {
  handleDeleteVaultFile,
  handleGetVaultFile,
  handleLinkVaultFile,
  handleUploadVaultFile,
  handleVaultStatus,
} from '../controllers/vaultController.js';
import {
  requireAdmin,
  requireAuth,
  requirePartnerOrAdmin,
  requireStaffOrAdmin,
} from '../middleware/auth.js';
import { notFoundApiHandler } from '../middleware/errorHandler.js';
import {
  adminAuthRateLimit,
  apiRateLimit,
  authRateLimit,
  enquiryRateLimit,
  mpinRateLimit,
  passwordResetRateLimit,
  paymentRateLimit,
  submitRateLimit,
  uploadRateLimit,
  webhookRateLimit,
} from '../middleware/rateLimit.js';
import {
  getLivenessStatus,
  runPersistenceReadinessCheck,
} from '../repositories/persistence.js';
import { getOperationalPersistenceHealth } from '../repositories/store.js';

type RouteFn = (req: Request, res: Response, next: NextFunction) => unknown;

/**
 * Express 4 does not catch rejected promises returned by async handlers.
 * Wrapping every route ensures PersistenceUnavailableError (503) and
 * PersistenceConflictError (409) always reach errorHandler cleanly.
 */
function asyncHandler(fn: RouteFn) {
  return (req: Request, res: Response, next: NextFunction) => {
    Promise.resolve(fn(req, res, next)).catch(next);
  };
}

export const apiRouter = Router();

apiRouter.use(apiRateLimit);

// --- Non-sensitive Liveness, Readiness & Service Health ---
apiRouter.get('/health', (_req, res) => {
  const liveness = getLivenessStatus();
  const persistence = getOperationalPersistenceHealth();
  return res.status(persistence.ready ? 200 : 503).json({
    ok: persistence.ready,
    alive: liveness.alive,
    uptimeSeconds: liveness.uptimeSeconds,
    persistence: {
      mode: persistence.mode,
      ready: persistence.ready,
      hydrated: persistence.hydrated,
    },
  });
});

apiRouter.get(
  '/ready',
  asyncHandler(async (_req, res) => {
    const mode = getOperationalPersistenceHealth().mode;
    const readiness = await runPersistenceReadinessCheck({
      probeDatabase: mode === 'firestore',
      probeStorage: mode === 'firestore',
    });
    return res.status(readiness.ready ? 200 : 503).json({
      ready: readiness.ready,
      checks: readiness.checks,
      checkedAtIso: new Date().toISOString(),
    });
  })
);

const PUBLIC_NON_OPERATIONAL_PATHS = new Set([
  '/health',
  '/ready',
  '/catalogue',
  '/catalogue/summary',
  '/support/config',
  '/payments/config',
]);

function requirePersistenceReady(_req: Request, res: Response, next: NextFunction) {
  const health = getOperationalPersistenceHealth();
  if (!health.hydrated) {
    return res.status(503).json({
      error: 'Service persistence backend is temporarily unavailable. Requests cannot be processed safely right now.',
      code: 'persistence_unavailable',
    });
  }
  return next();
}

apiRouter.use((req: Request, res: Response, next: NextFunction) => {
  if (PUBLIC_NON_OPERATIONAL_PATHS.has(req.path)) return next();
  return requirePersistenceReady(req, res, next);
});

// --- Authentication & Admin Bootstrap ---
apiRouter.get('/auth/admin/status', asyncHandler(handleAdminStatus));
apiRouter.post('/auth/admin/claim', adminAuthRateLimit, asyncHandler(handleAdminClaim));
apiRouter.post('/auth/admin/passcode-login', adminAuthRateLimit, asyncHandler(handleAdminPasscodeLogin));
apiRouter.post('/auth/register', authRateLimit, asyncHandler(handleRegister));
apiRouter.post('/auth/partner-apply', authRateLimit, asyncHandler(handlePartnerApply));
apiRouter.post('/auth/login', authRateLimit, asyncHandler(handleLogin));
apiRouter.post('/auth/forgot-password', passwordResetRateLimit, asyncHandler(handleForgotPassword));
apiRouter.post('/auth/reset-password', passwordResetRateLimit, asyncHandler(handleResetPassword));
apiRouter.post('/auth/logout', asyncHandler(handleLogout));
apiRouter.get('/auth/me', requireAuth, asyncHandler(handleMe));
apiRouter.get('/auth/profile', requireAuth, asyncHandler(handleGetProfile));
apiRouter.patch('/auth/profile', requireAuth, asyncHandler(handleUpdateProfile));
apiRouter.get('/support/config', asyncHandler(handlePublicSupportConfig));
apiRouter.post('/auth/mpin/setup', requireAuth, mpinRateLimit, asyncHandler(handleMpinSetup));
apiRouter.post('/auth/mpin/verify', requireAuth, mpinRateLimit, asyncHandler(handleMpinVerify));

// --- Sessions & DPDP Privacy ---
apiRouter.get('/sessions', requireAuth, asyncHandler(handleListSessions));
apiRouter.post('/sessions/:id/revoke', requireAuth, asyncHandler(handleRevokeSession));
apiRouter.post('/sessions/revoke-others', requireAuth, asyncHandler(handleRevokeOtherSessions));
apiRouter.get('/privacy/export', requireAuth, asyncHandler(handlePrivacyExport));
apiRouter.post('/privacy/delete-request', requireAuth, asyncHandler(handlePrivacyDeleteRequest));
apiRouter.post('/privacy/cancel-deletion', authRateLimit, asyncHandler(handlePrivacyCancelDeletion));

// --- Service Catalogue & Admin Service Studio ---
apiRouter.get('/catalogue', asyncHandler(handleGetCatalogue));
apiRouter.get('/catalogue/summary', asyncHandler(handleGetActiveCatalogueSummary));
apiRouter.put('/admin/catalogue', requireAuth, requireAdmin, asyncHandler(handleSaveAdminCatalogue));
apiRouter.get('/admin/catalogue/draft', requireAuth, requireAdmin, asyncHandler(handleGetCatalogueDraft));
apiRouter.put('/admin/catalogue/draft', requireAuth, requireAdmin, asyncHandler(handleSaveCatalogueDraft));
apiRouter.delete('/admin/catalogue/draft', requireAuth, requireAdmin, asyncHandler(handleDiscardCatalogueDraft));
apiRouter.post('/admin/catalogue/publish', requireAuth, requireAdmin, asyncHandler(handlePublishCatalogueDraft));
apiRouter.get('/admin/catalogue/versions', requireAuth, requireAdmin, asyncHandler(handleListCatalogueVersions));
apiRouter.post('/admin/catalogue/versions/:versionId/restore', requireAuth, requireAdmin, asyncHandler(handleRestoreCatalogueVersion));
apiRouter.post('/admin/catalogue/reset', requireAuth, requireAdmin, asyncHandler(handleResetAdminCatalogue));

// --- Applications & Customer Workflow ---
apiRouter.get('/applications/preview', requireAuth, asyncHandler(handlePreviewApplications));
apiRouter.post('/applications', requireAuth, submitRateLimit, asyncHandler(handleSubmitApplication));
apiRouter.post('/applications/sync', requireAuth, submitRateLimit, asyncHandler(handleSyncApplications));
apiRouter.get('/applications/mine', requireAuth, asyncHandler(handleMyApplications));
apiRouter.post('/applications/:id/resubmit', requireAuth, asyncHandler(handleResubmitDocument));
apiRouter.get('/applications/:id/messages', requireAuth, asyncHandler(handleGetMessages));
apiRouter.post('/applications/:id/messages', requireAuth, asyncHandler(handlePostMessage));
apiRouter.post('/applications/:id/escalate', requireAuth, asyncHandler(handleEscalateApplication));
apiRouter.post('/applications/:id/contact-consent', requireAuth, asyncHandler(handleUpdateContactConsent));
apiRouter.post('/applications/:id/reveal-contact', requireAuth, requirePartnerOrAdmin, asyncHandler(handleRevealContact));
apiRouter.post('/applications/:id/link-vault-file', requireAuth, asyncHandler(handleLinkVaultFile));

// --- Admin Operations (staff limited strictly to review/read/ticket-support routes) ---
apiRouter.get('/admin/audit', requireAuth, requireStaffOrAdmin, asyncHandler(handleAdminAudit));
apiRouter.post('/admin/audit/event', requireAuth, requireAdmin, asyncHandler(handleAdminAuditEvent));
apiRouter.get('/admin/diagnostics/persistence', requireAuth, requireAdmin, asyncHandler(handleAdminPersistenceDiagnostics));
apiRouter.post('/admin/users/:userId/force-logout', requireAuth, requireAdmin, asyncHandler(handleAdminForceLogout));
apiRouter.get('/admin/partners', requireAuth, requireAdmin, asyncHandler(handleAdminListPartners));
apiRouter.post('/admin/partners/:userId/decision', requireAuth, requireAdmin, asyncHandler(handleAdminPartnerDecision));
apiRouter.get('/admin/applications', requireAuth, requireStaffOrAdmin, asyncHandler(handleAdminListApplications));
apiRouter.post('/admin/applications/:id/assign', requireAuth, requireAdmin, asyncHandler(handleAdminAssignApplication));
apiRouter.post('/admin/applications/:id/verify-payment', requireAuth, requireAdmin, asyncHandler(handleAdminVerifyManualPayment));
apiRouter.post('/admin/applications/:id/pan-details', requireAuth, requireAdmin, asyncHandler(handleAdminPanDetails));
apiRouter.post('/admin/applications/:id/status', requireAuth, requireAdmin, asyncHandler(createTeamStatusHandler('admin')));
apiRouter.post('/admin/applications/:id/remarks', requireAuth, requireStaffOrAdmin, asyncHandler(createTeamRemarkHandler('admin')));
apiRouter.post('/admin/applications/:id/internal-notes', requireAuth, requireStaffOrAdmin, asyncHandler(createInternalNoteHandler('admin')));
apiRouter.get('/admin/analytics', requireAuth, requireAdmin, asyncHandler(handleAdminAnalytics));
apiRouter.get('/admin/payments', requirePersistenceReady, requireAuth, requireAdmin, asyncHandler(handleAdminListPayments));
apiRouter.post('/admin/payments/:orderId/refund', requirePersistenceReady, requireAuth, requireAdmin, paymentRateLimit, asyncHandler(handleAdminInitiateRefund));
apiRouter.post('/admin/payments/:orderId/refunds/:requestId/reconcile', requirePersistenceReady, requireAuth, requireAdmin, paymentRateLimit, asyncHandler(handleAdminReconcileRefund));
apiRouter.post('/admin/commission-rate', requireAuth, requireAdmin, asyncHandler(handleUpdateCommissionRate));
apiRouter.post('/admin/payouts/:id/settle', requireAuth, requireAdmin, asyncHandler(handleSettlePayout));
apiRouter.get('/admin/tickets', requireAuth, requireStaffOrAdmin, asyncHandler(handleAdminListTickets));
apiRouter.post('/admin/tickets/:id/status', requireAuth, requireStaffOrAdmin, asyncHandler(handleAdminUpdateTicketStatus));
apiRouter.post('/admin/tickets/:id/messages', requireAuth, requireStaffOrAdmin, asyncHandler(handlePostAdminTicketMessage));
apiRouter.post('/admin/tickets/:id/assign', requireAuth, requireStaffOrAdmin, asyncHandler(handleAdminAssignTicket));
apiRouter.post('/admin/broadcast', requireAuth, requireAdmin, asyncHandler(handleAdminBroadcast));

// --- Partner Desk ---
apiRouter.get('/partner/applications', requireAuth, requirePartnerOrAdmin, asyncHandler(handlePartnerListApplications));
apiRouter.post('/partner/applications/:id/status', requireAuth, requirePartnerOrAdmin, asyncHandler(createTeamStatusHandler('partner')));
apiRouter.post('/partner/applications/:id/remarks', requireAuth, requirePartnerOrAdmin, asyncHandler(createTeamRemarkHandler('partner')));
apiRouter.post('/partner/applications/:id/internal-notes', requireAuth, requirePartnerOrAdmin, asyncHandler(createInternalNoteHandler('partner')));
apiRouter.get('/partner/payouts', requireAuth, requirePartnerOrAdmin, asyncHandler(handlePartnerPayouts));

// --- Notifications & Support Tickets ---
apiRouter.get('/notifications', requireAuth, asyncHandler(handleListNotifications));
apiRouter.post('/notifications/:id/read', requireAuth, asyncHandler(handleMarkNotificationRead));
apiRouter.post('/notifications/read-all', requireAuth, asyncHandler(handleMarkAllNotificationsRead));
apiRouter.get('/tickets', requireAuth, asyncHandler(handleListTickets));
apiRouter.post('/tickets', requireAuth, enquiryRateLimit, asyncHandler(handleCreateTicket));
apiRouter.post('/tickets/:id/messages', requireAuth, enquiryRateLimit, asyncHandler(handlePostCustomerTicketMessage));

// --- Encrypted Document Vault ---
apiRouter.get('/vault/status', requireAuth, asyncHandler(handleVaultStatus));
apiRouter.post('/vault/files', requireAuth, uploadRateLimit, asyncHandler(handleUploadVaultFile));
apiRouter.get('/vault/files/:fileId', requireAuth, asyncHandler(handleGetVaultFile));
apiRouter.delete('/vault/files/:fileId', requireAuth, asyncHandler(handleDeleteVaultFile));

// --- Razorpay TEST-Mode Payments ---
apiRouter.get('/payments/config', asyncHandler(handlePaymentConfig));
apiRouter.post('/payments/create-order', requireAuth, paymentRateLimit, asyncHandler(handleCreateOrder));
apiRouter.post('/payments/verify', requireAuth, paymentRateLimit, asyncHandler(handleVerifyPayment));
apiRouter.post('/payments/webhook', webhookRateLimit, asyncHandler(handlePaymentWebhook));
apiRouter.get('/payments/receipt/:orderId', requireAuth, asyncHandler(handlePaymentReceipt));

// Unknown API guard
apiRouter.use(notFoundApiHandler);
