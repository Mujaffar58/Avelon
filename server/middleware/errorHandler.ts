import type { NextFunction, Request, Response } from 'express';
import {
  PersistenceConflictError,
  PersistenceUnavailableError,
} from '../repositories/persistence.js';
import { logger } from '../utils/logger.js';

export function errorHandler(
  err: Error,
  req: Request,
  res: Response,
  _next: NextFunction
): void {
  if (err instanceof PersistenceConflictError) {
    logger.warn('persistence_conflict', {
      method: req.method,
      path: req.path,
      error: err.message,
    });
    if (res.headersSent) return;
    res.status(409).json({
      error: 'This record was updated concurrently. Please refresh and try again.',
      code: 'CONFLICT',
    });
    return;
  }
  if (err instanceof PersistenceUnavailableError) {
    logger.error('persistence_unavailable', {
      method: req.method,
      path: req.path,
      error: err.message,
      ...(err.partialCommit ? { partialCommit: err.partialCommit } : {}),
    });
    if (res.headersSent) return;
    res.status(503).json({
      error: 'Durable data storage is temporarily unavailable. Your change was not saved.',
      code: 'PERSISTENCE_UNAVAILABLE',
    });
    return;
  }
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
