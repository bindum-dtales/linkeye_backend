import { Router } from 'express'
import { z } from 'zod'
import { optionalAuth } from '../middleware/auth.ts'
import { handler, ok } from '../middleware/validate.ts'
import { search } from '../services/docs.ts'

export const searchRouter: Router = Router()

searchRouter.get(
  '/',
  optionalAuth,
  handler(async (req, res) => {
    const { q, limit } = z
      .object({ q: z.string().default(''), limit: z.coerce.number().int().min(1).max(50).default(20) })
      .parse(req.query)

    const results = await search(q, limit, { includeDrafts: Boolean(req.user) })
    return ok(res, { query: q, count: results.length, results })
  }),
)
