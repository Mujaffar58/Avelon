import type { NextFunction, Request, Response } from 'express';

interface Bucket {
  count: number;
  resetAt: number;
}

const allBuckets: Map<string, Bucket>[] = [];

function getTrustedClientIp(req: Request): string {
  // Rely on Express req.ip (respects `app.set('trust proxy', 1)`) instead of raw client-spoofable X-Forwarded-For[0]
  return req.ip || req.socket?.remoteAddress || 'unknown';
}

function createRateLimiter(options: {
  windowMs: number;
  maxRequests: number;
  message: string;
  keyPrefix: string;
}) {
  const buckets = new Map<string, Bucket>();
  allBuckets.push(buckets);

  // Periodic cleanup to avoid unbounded memory growth
  const interval = setInterval(() => {
    const now = Date.now();
    for (const [k, b] of buckets.entries()) {
      if (now >= b.resetAt) buckets.delete(k);
    }
  }, Math.max(60_000, options.windowMs));
  interval.unref();

  return (req: Request, res: Response, next: NextFunction) => {
    const ip = getTrustedClientIp(req);
    const key = `${options.keyPrefix}:${ip}:${req.path}`;
    const now = Date.now();
    const existing = buckets.get(key);
    if (!existing || now >= existing.resetAt) {
      buckets.set(key, { count: 1, resetAt: now + options.windowMs });
      return next();
    }
    if (existing.count >= options.maxRequests) {
      const retryAfterSec = Math.ceil((existing.resetAt - now) / 1000);
      res.setHeader('Retry-After', String(retryAfterSec));
      return res.status(429).json({
        error: options.message,
        retryAfterSeconds: retryAfterSec,
      });
    }
    existing.count += 1;
    return next();
  };
}

export function resetRateLimitersForTest(): void {
  for (const map of allBuckets) {
    map.clear();
  }
}

export const authRateLimit = createRateLimiter({
  keyPrefix: 'auth',
  windowMs: 60_000,
  maxRequests: 20,
  message: 'Too many authentication attempts. Please wait a minute and try again.',
});

export const adminAuthRateLimit = createRateLimiter({
  keyPrefix: 'admin-auth',
  windowMs: 15 * 60_000,
  maxRequests: 10,
  message: 'Too many administrator authentication attempts. Please try again later.',
});

export const passwordResetRateLimit = createRateLimiter({
  keyPrefix: 'password-reset',
  windowMs: 15 * 60_000,
  maxRequests: 5,
  message: 'Too many password reset requests. Please wait 15 minutes and try again.',
});

export const mpinRateLimit = createRateLimiter({
  keyPrefix: 'mpin',
  windowMs: 5 * 60_000,
  maxRequests: 10,
  message: 'Too many MPIN verification attempts. Please wait a few minutes.',
});

export const submitRateLimit = createRateLimiter({
  keyPrefix: 'submit',
  windowMs: 60_000,
  maxRequests: 20,
  message: 'Too many application submissions. Please wait a moment and try again.',
});

export const paymentRateLimit = createRateLimiter({
  keyPrefix: 'payment',
  windowMs: 60_000,
  maxRequests: 15,
  message: 'Too many payment requests. Please wait a moment and try again.',
});

export const webhookRateLimit = createRateLimiter({
  keyPrefix: 'webhook',
  windowMs: 60_000,
  maxRequests: 60,
  message: 'Webhook rate limit exceeded.',
});

export const uploadRateLimit = createRateLimiter({
  keyPrefix: 'upload',
  windowMs: 60_000,
  maxRequests: 25,
  message: 'Too many upload requests. Please slow down and try again.',
});

export const enquiryRateLimit = createRateLimiter({
  keyPrefix: 'enquiry',
  windowMs: 60_000,
  maxRequests: 15,
  message: 'Too many enquiries submitted. Please wait a moment and try again.',
});

export const apiRateLimit = createRateLimiter({
  keyPrefix: 'api',
  windowMs: 60_000,
  maxRequests: 120,
  message: 'Too many requests. Please slow down and try again.',
});
