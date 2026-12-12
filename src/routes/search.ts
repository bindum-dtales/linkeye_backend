import { Router } from 'express'
import { z } from 'zod'
import { optionalAuth } from '../middleware/auth.ts'
import { handler, ok } from '../middleware/validate.ts'
import { search } from '../services/docs.ts'
import { isSpaceId, type SpaceId } from '../lib/spaces.ts'

export const searchRouter: Router = Router()

searchRouter.get(
  '/',
  optionalAuth,
  handler(async (req, res) => {
    const { q, limit, space } = z
      .object({
        q: z.string().default(''),
        limit: z.coerce.number().int().min(1).max(50).default(20),
        /**
         * Optional comma-separated space ids (`matrix`, `neo-v1,neo-v2`, ...)
         * that confine results to one product's documentation. Unknown ids are
         * rejected rather than ignored, so a typo cannot silently widen a
         * product-scoped search to every product.
         */
        space: z
          .string()
          .optional()
          .transform((value) => (value ? value.split(',').map((s) => s.trim()).filter(Boolean) : []))
          .refine((ids) => ids.every(isSpaceId), { message: 'Unknown documentation space' }),
      })
      .parse(req.query)

    const results = await search(q, limit, { includeDrafts: Boolean(req.user), spaces: space as SpaceId[] })
    return ok(res, { query: q, count: results.length, results })
  }),
)
