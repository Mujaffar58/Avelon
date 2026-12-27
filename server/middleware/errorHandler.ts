import type { NextFunction, Request, Response } from 'express';
import { logger } from '../utils/logger.js';

export function errorHandler(
  err: Error,
  req: Request,
  res: Response,
  _next: NextFunction
): void {
  logger.error('unhandled_api_error', {
    method: req.method,
    path: req.path,
    error: err?.message || 'Unknown error',
  });
  if (res.headersSent) return;
  res.status(500).json({
    error: 'An unexpected server error occurred. Please try again.',
  });
}

export function notFoundApiHandler(_req: Request, res: Response): void {
  res.status(404).json({ error: 'API endpoint not found.' });
}
