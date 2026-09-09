import type { NextFunction, Request, Response } from 'express'
import { ApiError } from '../lib/errors.ts'
import { verifyToken, type TokenPayload } from '../lib/auth.ts'

declare global {
  // eslint-disable-next-line @typescript-eslint/no-namespace
  namespace Express {
    interface Request {
      user?: TokenPayload
    }
  }
}

/**
 * Accepts the token from an `Authorization: Bearer` header or the httpOnly
 * `token` cookie login sets, so browser and API clients share one middleware.
 */
function readToken(req: Request): string | undefined {
  const header = req.get('authorization')
  if (header?.startsWith('Bearer ')) return header.slice(7).trim()

  for (const part of (req.get('cookie') ?? '').split(';')) {
    const [name, ...rest] = part.trim().split('=')
    if (name === 'token') return decodeURIComponent(rest.join('='))
  }
  return undefined
}

export function requireAuth(req: Request, _res: Response, next: NextFunction): void {
  const token = readToken(req)
  if (!token) return next(ApiError.unauthorized())
  try {
    req.user = verifyToken(token)
    next()
  } catch {
    next(ApiError.unauthorized('Invalid or expired token'))
  }
}

export function requireRole(...roles: TokenPayload['role'][]) {
  return (req: Request, _res: Response, next: NextFunction): void => {
    if (!req.user) return next(ApiError.unauthorized())
    if (!roles.includes(req.user.role)) return next(ApiError.forbidden())
    next()
  }
}

/** Attaches the user when a valid token is present, but never rejects. */
export function optionalAuth(req: Request, _res: Response, next: NextFunction): void {
  const token = readToken(req)
  if (token) {
    try {
      req.user = verifyToken(token)
    } catch {
      /* anonymous */
    }
  }
  next()
}
