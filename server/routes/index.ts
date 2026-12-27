import { Router } from 'express';
import {
  handleAdminAnalytics,
  handleAdminAudit,
  handleAdminAuditEvent,
  handleAdminBroadcast,
  handleAdminListPartners,
  handleAdminListTickets,
  handleAdminPartnerDecision,
  handleAdminUpdateTicketStatus,
  handleCreateTicket,
  handleListNotifications,
  handleListTickets,
  handleMarkAllNotificationsRead,
  handleMarkNotificationRead,
  handlePartnerPayouts,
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
  handleSubmitApplication,
  handleSyncApplications,
} from '../controllers/applicationController.js';
import {
  handleAdminClaim,
  handleAdminPasscodeLogin,
  handleAdminStatus,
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
  handleRegister,
  handleRevokeOtherSessions,
  handleRevokeSession,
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
  paymentRateLimit,
  submitRateLimit,
  uploadRateLimit,
  webhookRateLimit,
} from '../middleware/rateLimit.js';
import { getOperationalPersistenceHealth } from '../repositories/store.js';

export const apiRouter = Router();

apiRouter.use(apiRateLimit);

// --- Non-sensitive Service Health ---
apiRouter.get('/health', (_req, res) => {
  const persistence = getOperationalPersistenceHealth();
  return res.status(persistence.ready ? 200 : 503).json({
    ok: persistence.ready,
    persistence: {
      mode: persistence.mode,
      ready: persistence.ready,
    },
  });
});

// --- Authentication & Admin Bootstrap ---
apiRouter.get('/auth/admin/status', handleAdminStatus);
apiRouter.post('/auth/admin/claim', adminAuthRateLimit, handleAdminClaim);
apiRouter.post('/auth/admin/passcode-login', adminAuthRateLimit, handleAdminPasscodeLogin);
apiRouter.post('/auth/register', authRateLimit, handleRegister);
apiRouter.post('/auth/partner-apply', authRateLimit, handlePartnerApply);
apiRouter.post('/auth/login', authRateLimit, handleLogin);
apiRouter.post('/auth/logout', handleLogout);
apiRouter.get('/auth/me', requireAuth, handleMe);
apiRouter.post('/auth/mpin/setup', requireAuth, mpinRateLimit, handleMpinSetup);
apiRouter.post('/auth/mpin/verify', requireAuth, mpinRateLimit, handleMpinVerify);

// --- Sessions & DPDP Privacy ---
apiRouter.get('/sessions', requireAuth, handleListSessions);
apiRouter.post('/sessions/:id/revoke', requireAuth, handleRevokeSession);
apiRouter.post('/sessions/revoke-others', requireAuth, handleRevokeOtherSessions);
apiRouter.get('/privacy/export', requireAuth, handlePrivacyExport);
apiRouter.post('/privacy/delete-request', requireAuth, handlePrivacyDeleteRequest);
apiRouter.post('/privacy/cancel-deletion', requireAuth, handlePrivacyCancelDeletion);

// --- Service Catalogue & Admin Service Studio ---
apiRouter.get('/catalogue', handleGetCatalogue);
apiRouter.get('/catalogue/summary', handleGetActiveCatalogueSummary);
apiRouter.put('/admin/catalogue', requireAuth, requireAdmin, handleSaveAdminCatalogue);
apiRouter.get('/admin/catalogue/draft', requireAuth, requireAdmin, handleGetCatalogueDraft);
apiRouter.put('/admin/catalogue/draft', requireAuth, requireAdmin, handleSaveCatalogueDraft);
apiRouter.delete('/admin/catalogue/draft', requireAuth, requireAdmin, handleDiscardCatalogueDraft);
apiRouter.post('/admin/catalogue/publish', requireAuth, requireAdmin, handlePublishCatalogueDraft);
apiRouter.get('/admin/catalogue/versions', requireAuth, requireAdmin, handleListCatalogueVersions);
apiRouter.post('/admin/catalogue/versions/:versionId/restore', requireAuth, requireAdmin, handleRestoreCatalogueVersion);
apiRouter.post('/admin/catalogue/reset', requireAuth, requireAdmin, handleResetAdminCatalogue);

// --- Applications & Customer Workflow ---
apiRouter.get('/applications/preview', requireAuth, handlePreviewApplications);
apiRouter.post('/applications', requireAuth, submitRateLimit, handleSubmitApplication);
apiRouter.post('/applications/sync', requireAuth, submitRateLimit, handleSyncApplications);
apiRouter.get('/applications/mine', requireAuth, handleMyApplications);
apiRouter.post('/applications/:id/resubmit', requireAuth, handleResubmitDocument);
apiRouter.get('/applications/:id/messages', requireAuth, handleGetMessages);
apiRouter.post('/applications/:id/messages', requireAuth, handlePostMessage);
apiRouter.post('/applications/:id/escalate', requireAuth, handleEscalateApplication);
apiRouter.post('/applications/:id/link-vault-file', requireAuth, handleLinkVaultFile);

// --- Admin Operations (staff limited strictly to review/read/ticket-support routes) ---
apiRouter.get('/admin/audit', requireAuth, requireStaffOrAdmin, handleAdminAudit);
apiRouter.post('/admin/audit/event', requireAuth, requireAdmin, handleAdminAuditEvent);
apiRouter.get('/admin/partners', requireAuth, requireAdmin, handleAdminListPartners);
apiRouter.post('/admin/partners/:userId/decision', requireAuth, requireAdmin, handleAdminPartnerDecision);
apiRouter.get('/admin/applications', requireAuth, requireStaffOrAdmin, handleAdminListApplications);
apiRouter.post('/admin/applications/:id/assign', requireAuth, requireAdmin, handleAdminAssignApplication);
apiRouter.post('/admin/applications/:id/verify-payment', requireAuth, requireAdmin, handleAdminVerifyManualPayment);
apiRouter.post('/admin/applications/:id/pan-details', requireAuth, requireAdmin, handleAdminPanDetails);
apiRouter.post('/admin/applications/:id/status', requireAuth, requireAdmin, createTeamStatusHandler('admin'));
apiRouter.post('/admin/applications/:id/remarks', requireAuth, requireStaffOrAdmin, createTeamRemarkHandler('admin'));
apiRouter.post('/admin/applications/:id/internal-notes', requireAuth, requireStaffOrAdmin, createInternalNoteHandler('admin'));
apiRouter.get('/admin/analytics', requireAuth, requireAdmin, handleAdminAnalytics);
apiRouter.post('/admin/commission-rate', requireAuth, requireAdmin, handleUpdateCommissionRate);
apiRouter.post('/admin/payouts/:id/settle', requireAuth, requireAdmin, handleSettlePayout);
apiRouter.get('/admin/tickets', requireAuth, requireStaffOrAdmin, handleAdminListTickets);
apiRouter.post('/admin/tickets/:id/status', requireAuth, requireStaffOrAdmin, handleAdminUpdateTicketStatus);
apiRouter.post('/admin/broadcast', requireAuth, requireAdmin, handleAdminBroadcast);

// --- Partner Desk ---
apiRouter.get('/partner/applications', requireAuth, requirePartnerOrAdmin, handlePartnerListApplications);
apiRouter.post('/partner/applications/:id/status', requireAuth, requirePartnerOrAdmin, createTeamStatusHandler('partner'));
apiRouter.post('/partner/applications/:id/remarks', requireAuth, requirePartnerOrAdmin, createTeamRemarkHandler('partner'));
apiRouter.post('/partner/applications/:id/internal-notes', requireAuth, requirePartnerOrAdmin, createInternalNoteHandler('partner'));
apiRouter.get('/partner/payouts', requireAuth, requirePartnerOrAdmin, handlePartnerPayouts);

// --- Notifications & Support Tickets ---
apiRouter.get('/notifications', requireAuth, handleListNotifications);
apiRouter.post('/notifications/:id/read', requireAuth, handleMarkNotificationRead);
apiRouter.post('/notifications/read-all', requireAuth, handleMarkAllNotificationsRead);
apiRouter.get('/tickets', requireAuth, handleListTickets);
apiRouter.post('/tickets', requireAuth, enquiryRateLimit, handleCreateTicket);

// --- Encrypted Document Vault ---
apiRouter.get('/vault/status', requireAuth, handleVaultStatus);
apiRouter.post('/vault/files', requireAuth, uploadRateLimit, handleUploadVaultFile);
apiRouter.get('/vault/files/:fileId', requireAuth, handleGetVaultFile);
apiRouter.delete('/vault/files/:fileId', requireAuth, handleDeleteVaultFile);

// --- Razorpay TEST-Mode Payments ---
apiRouter.get('/payments/config', handlePaymentConfig);
apiRouter.post('/payments/create-order', requireAuth, paymentRateLimit, handleCreateOrder);
apiRouter.post('/payments/verify', requireAuth, paymentRateLimit, handleVerifyPayment);
apiRouter.post('/payments/webhook', webhookRateLimit, handlePaymentWebhook);
apiRouter.get('/payments/receipt/:orderId', requireAuth, handlePaymentReceipt);

// Unknown API guard
apiRouter.use(notFoundApiHandler);
