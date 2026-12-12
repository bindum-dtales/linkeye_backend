import { Router } from 'express'
import { ApiError } from '../lib/errors.ts'
import { isSpaceId } from '../lib/spaces.ts'
import { optionalAuth } from '../middleware/auth.ts'
import { handler, ok, param } from '../middleware/validate.ts'
import { listSpaces, spaceIndex } from '../services/docs.ts'

/**
 * Product-scoped documentation.
 *
 *   GET /api/spaces          every space (neo-v1, neo-v2, siteintel, matrix,
 *                            neo-guide) with its page count
 *   GET /api/spaces/:space   one space's navigation: root folder, tree,
 *                            byPath, reading order and search corpus — nothing
 *                            from any other product
 *
 * Same visibility rules as /api/docs: anonymous readers see PUBLISHED nodes
 * only; a signed-in editor also sees drafts. Folders the portal expects but
 * the database does not hold yet come back as `placeholder: true`.
 */
export const spacesRouter: Router = Router()

const scope = (req: { user?: unknown }) => ({ includeDrafts: Boolean(req.user) })

spacesRouter.get('/', optionalAuth, handler(async (req, res) => ok(res, await listSpaces(scope(req)))))

spacesRouter.get(
  '/:space',
  optionalAuth,
  handler(async (req, res) => {
    const id = param(req, 'space')
    if (!isSpaceId(id)) throw ApiError.notFound('SPACE_NOT_FOUND', 'Unknown documentation space')
    return ok(res, await spaceIndex(id, scope(req)))
  }),
)
