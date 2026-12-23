import type { Request, Response, NextFunction, RequestHandler } from 'express';
import { ZodError } from 'zod';
import { recordErrorLog } from '../services/audit.js';

export class AppError extends Error {
  statusCode: number;
  code?: string;
  details?: unknown;

  constructor(statusCode: number, message: string, code?: string, details?: unknown) {
    super(message);
    this.statusCode = statusCode;
    this.code = code;
    this.details = details;
    Object.setPrototypeOf(this, AppError.prototype);
  }
}

export function asyncHandler(
  fn: (req: Request, res: Response, next: NextFunction) => Promise<unknown>
): RequestHandler {
  return (req, res, next) => {
    Promise.resolve(fn(req, res, next)).catch(next);
  };
}

export function errorHandler(err: unknown, req: Request, res: Response, _next: NextFunction): void {
  if (err instanceof AppError) {
    if (err.statusCode >= 500) {
      void recordErrorLog({
        route: req.originalUrl || req.path,
        method: req.method,
        statusCode: err.statusCode,
        message: err.message,
      });
    }
    res.status(err.statusCode).json({
      error: err.message,
      ...(err.code ? { code: err.code } : {}),
      ...(err.details ? { details: err.details } : {}),
    });
    return;
  }

  if (err instanceof ZodError) {
    const first = err.errors[0];
    res.status(400).json({
      error: first ? `${first.path.join('.') || 'input'}: ${first.message}` : 'Validation failed',
      code: 'VALIDATION_ERROR',
      details: err.errors,
    });
    return;
  }

  if (typeof err === 'object' && err !== null) {
    const maybePrisma = err as { code?: string; status?: number; type?: string; message?: string };

    if (maybePrisma.type === 'entity.parse.failed' || (maybePrisma.status === 400 && err instanceof SyntaxError)) {
      res.status(400).json({ error: 'Invalid JSON request body', code: 'INVALID_JSON' });
      return;
    }

    if (maybePrisma.code === 'P2002') {
      res.status(409).json({ error: 'Resource already exists', code: 'CONFLICT' });
      return;
    }

    if (maybePrisma.code === 'P2025') {
      res.status(404).json({ error: 'Resource not found', code: 'NOT_FOUND' });
      return;
    }
  }

  const msg = err instanceof Error ? err.message : 'Internal server error';
  console.error('[ERROR]', err);
  void recordErrorLog({
    route: req.originalUrl || req.path,
    method: req.method,
    statusCode: 500,
    message: msg,
  });

  res.status(500).json({
    error: 'Internal server error',
    code: 'INTERNAL_ERROR',
  });
}
