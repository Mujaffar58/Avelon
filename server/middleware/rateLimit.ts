import type { NextFunction, Request, Response } from 'express';

interface Bucket {
  count: number;
  resetAt: number;
}

function createRateLimiter(options: {
  windowMs: number;
  maxRequests: number;
  message: string;
}) {
  const buckets = new Map<string, Bucket>();

  // Periodic cleanup to avoid unbounded memory growth
  const interval = setInterval(() => {
    const now = Date.now();
    for (const [k, b] of buckets.entries()) {
      if (now >= b.resetAt) buckets.delete(k);
    }
  }, Math.max(60_000, options.windowMs));
  interval.unref();

  return (req: Request, res: Response, next: NextFunction) => {
    const ip =
      (req.headers['x-forwarded-for'] as string | undefined)?.split(',')[0]?.trim() ||
      req.ip ||
      'unknown';
    const key = `${ip}:${req.path}`;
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

export const authRateLimit = createRateLimiter({
  windowMs: 60_000,
  maxRequests: 20,
  message: 'Too many authentication attempts. Please wait a minute and try again.',
});

export const paymentRateLimit = createRateLimiter({
  windowMs: 60_000,
  maxRequests: 15,
  message: 'Too many payment requests. Please wait a moment and try again.',
});

export const uploadRateLimit = createRateLimiter({
  windowMs: 60_000,
  maxRequests: 25,
  message: 'Too many upload requests. Please slow down and try again.',
});

export const apiRateLimit = createRateLimiter({
  windowMs: 60_000,
  maxRequests: 120,
  message: 'Too many requests. Please slow down and try again.',
});
