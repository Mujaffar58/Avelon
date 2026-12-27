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
  const httpErr = err as Error & { status?: number; statusCode?: number; type?: string };
  if (
    err instanceof SyntaxError &&
    (httpErr.status === 400 || httpErr.statusCode === 400 || httpErr.type === 'entity.parse.failed')
  ) {
    logger.warn('malformed_json_request', { method: req.method, path: req.path });
    if (res.headersSent) return;
    res.status(400).json({
      error: 'Invalid JSON request payload.',
      code: 'INVALID_JSON',
    });
    return;
  }
  if (httpErr.type === 'entity.too.large' || httpErr.status === 413 || httpErr.statusCode === 413) {
    logger.warn('payload_too_large', { method: req.method, path: req.path });
    if (res.headersSent) return;
    res.status(413).json({
      error: 'Request payload exceeds the maximum allowed size.',
      code: 'PAYLOAD_TOO_LARGE',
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
