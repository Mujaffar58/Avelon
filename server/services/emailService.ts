import { logger } from '../utils/logger.js';

export type EmailDeliveryStatus =
  | 'sent'
  | 'delivery_failed'
  | 'provider_unavailable';

export interface EmailSendResult {
  status: EmailDeliveryStatus;
  provider: 'resend' | 'none';
  messageId?: string;
  errorCode?: string;
}

export type PasswordResetEmailPayload = {
  to: string;
  resetLink: string;
  expiresInMinutes: number;
};

type EmailSenderFn = (payload: PasswordResetEmailPayload) => Promise<EmailSendResult>;

let testEmailSender: EmailSenderFn | null = null;

/** Strictly for automated tests when NODE_ENV=test or AVELON_TEST_MODE=1. Never active in production. */
export function setEmailSenderForTest(fn: EmailSenderFn | null): void {
  if (process.env.NODE_ENV !== 'test' && process.env.AVELON_TEST_MODE !== '1') {
    throw new Error('setEmailSenderForTest is only permitted in test mode.');
  }
  testEmailSender = fn;
}

export function getConfiguredEmailProvider(): 'resend' | 'none' {
  const resendKey = (process.env.RESEND_API_KEY || '').trim();
  const fromAddr = (process.env.EMAIL_FROM || '').trim();
  if (resendKey && fromAddr) return 'resend';
  return 'none';
}

export function isTransactionalEmailConfigured(): boolean {
  if (testEmailSender && (process.env.NODE_ENV === 'test' || process.env.AVELON_TEST_MODE === '1')) {
    return true;
  }
  return getConfiguredEmailProvider() === 'resend';
}

function buildResetBaseUrl(): string {
  const raw = (process.env.APP_URL || '').trim().replace(/\/+$/, '');
  if (raw && /^https?:\/\//i.test(raw)) return raw;
  return 'http://localhost:3000';
}

export function buildPasswordResetLink(rawToken: string): string {
  return `${buildResetBaseUrl()}/?resetToken=${encodeURIComponent(rawToken)}`;
}

/**
 * Sends a password reset email via the real Resend HTTPS API when RESEND_API_KEY and EMAIL_FROM
 * are configured. Never fabricates success/queued status and never logs the raw reset link/token.
 */
export async function sendPasswordResetEmail(
  payload: PasswordResetEmailPayload
): Promise<EmailSendResult> {
  if (testEmailSender && (process.env.NODE_ENV === 'test' || process.env.AVELON_TEST_MODE === '1')) {
    return testEmailSender(payload);
  }

  const resendKey = (process.env.RESEND_API_KEY || '').trim();
  const fromAddr = (process.env.EMAIL_FROM || '').trim();
  if (!resendKey || !fromAddr) {
    if ((process.env.SMTP_HOST || '').trim()) {
      logger.warn('password_reset_email_transport_unsupported', {
        reason: 'smtp_configured_without_transport_driver',
      });
    }
    return {
      status: 'provider_unavailable',
      provider: 'none',
      errorCode: 'EMAIL_PROVIDER_NOT_CONFIGURED',
    };
  }

  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 10_000);
  try {
    const resp = await fetch('https://api.resend.com/emails', {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${resendKey}`,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({
        from: fromAddr,
        to: [payload.to],
        subject: 'AVELON — Password Reset Request',
        text: [
          'A password reset was requested for your AVELON account.',
          `Use the following single-use link within ${payload.expiresInMinutes} minutes:`,
          payload.resetLink,
          '',
          'If you did not request this reset, you can safely ignore this email.',
        ].join('\n'),
      }),
      signal: controller.signal,
    });

    if (!resp.ok) {
      logger.error('password_reset_email_send_failed', {
        provider: 'resend',
        httpStatus: resp.status,
      });
      return {
        status: 'delivery_failed',
        provider: 'resend',
        errorCode: `RESEND_HTTP_${resp.status}`,
      };
    }

    const body = (await resp.json().catch(() => ({}))) as { id?: string };
    return {
      status: 'sent',
      provider: 'resend',
      ...(typeof body.id === 'string' && body.id ? { messageId: body.id } : {}),
    };
  } catch (err) {
    logger.error('password_reset_email_network_error', {
      provider: 'resend',
      errorType: err instanceof Error ? err.name : 'UnknownError',
    });
    return {
      status: 'delivery_failed',
      provider: 'resend',
      errorCode: err instanceof Error && err.name === 'AbortError' ? 'RESEND_TIMEOUT' : 'RESEND_NETWORK_ERROR',
    };
  } finally {
    clearTimeout(timer);
  }
}
