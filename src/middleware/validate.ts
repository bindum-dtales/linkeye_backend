import type { NextFunction, Request, Response } from 'express'
import type { ZodType } from 'zod'

/** Replaces `req.body` with the parsed value so handlers see typed, clean input. */
export function validate<T>(schema: ZodType<T>) {
  return (req: Request, _res: Response, next: NextFunction): void => {
    const result = schema.safeParse(req.body)
    if (!result.success) return next(result.error)
    req.body = result.data
    next()
  }
}

/** Wraps an async handler so rejections reach the error middleware. */
export function handler(
  fn: (req: Request, res: Response) => Promise<unknown>,
) {
  return (req: Request, res: Response, next: NextFunction): void => {
    fn(req, res).catch(next)
  }
}

/**
 * The standard success envelope.
 *
 * Every JSON response is marked `no-store`. Documentation changes the moment an
 * editor presses Publish, so a reader holding a cached `/api/docs/index` or a
 * cached article body would keep seeing the previous version until the entry
 * aged out — the exact staleness the publish workflow exists to remove. None of
 * these responses is expensive enough for caching to be worth that, and auth
 * responses must not be stored at all. Static `/uploads` keeps its own long
 * max-age: uploaded files are immutable and are served outside this helper.
 */
export const ok = (res: Response, data: unknown, status = 200) =>
  res.status(status).set('Cache-Control', 'no-store').json({ success: true, data })

/** Express 5 types a route param as `string | string[]`; routes want one string. */
export const param = (req: Request, name: string): string => {
  const value = req.params[name]
  return Array.isArray(value) ? value.join('/') : (value ?? '')
}
