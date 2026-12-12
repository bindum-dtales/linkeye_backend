import type { NextFunction, Request, Response } from 'express'
import { DbError } from '../lib/db.ts'
import { ZodError } from 'zod'
import { MulterError } from 'multer'
import { ApiError } from '../lib/errors.ts'
import { env } from '../config/env.ts'

export function notFoundHandler(_req: Request, res: Response): void {
  res.status(404).json({
    success: false,
    error: { code: 'ROUTE_NOT_FOUND', message: 'Endpoint not found' },
  })
}

/** Maps every thrown shape onto the one response envelope. */
export function errorHandler(
  err: unknown,
  _req: Request,
  res: Response,
  _next: NextFunction,
): void {
  if (err instanceof ApiError) {
    res.status(err.status).json({ success: false, error: { code: err.code, message: err.message } })
    return
  }

  if (err instanceof ZodError) {
    res.status(400).json({
      success: false,
      error: {
        code: 'VALIDATION_ERROR',
        message: 'Request validation failed',
        details: err.issues.map((i) => ({ path: i.path.join('.'), message: i.message })),
      },
    })
    return
  }

  if (err instanceof MulterError) {
    const code = err.code === 'LIMIT_FILE_SIZE' ? 'FILE_TOO_LARGE' : 'UPLOAD_ERROR'
    res.status(400).json({ success: false, error: { code, message: err.message } })
    return
  }

  if (err instanceof DbError) {
    // The database was never reached (DNS, connection, TLS, timeout): a
    // dependency outage, not a bug in the request. The host is already logged
    // by src/lib/db.ts; the client is told nothing more.
    if (err.unavailable) {
      res.status(503).set('Retry-After', '30').json({
        success: false,
        error: {
          code: 'DATABASE_UNAVAILABLE',
          message: 'The documentation database is temporarily unreachable. Please retry shortly.',
        },
      })
      return
    }

    // 23505 unique_violation was Prisma's P2002; PGRST116 (no row for a
    // single() query) was P2025. Same status codes, same response bodies.
    if (err.code === '23505') {
      res.status(409).json({
        success: false,
        error: { code: 'DUPLICATE_ENTRY', message: 'A record with those unique values already exists' },
      })
      return
    }
    if (err.code === 'PGRST116') {
      res.status(404).json({ success: false, error: { code: 'NOT_FOUND', message: 'Record not found' } })
      return
    }
  }

  // Unexpected: log server-side, tell the client nothing beyond the code.
  console.error(err)
  res.status(500).json({
    success: false,
    error: {
      code: 'INTERNAL_ERROR',
      message: env.isProduction ? 'Internal server error' : String((err as Error)?.message ?? err),
    },
  })
}
