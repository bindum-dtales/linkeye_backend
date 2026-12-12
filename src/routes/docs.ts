import { Router } from 'express'
import { z } from 'zod'
import { db, many, maybe } from '../lib/db.ts'
import type { DocNode, Revision } from '../lib/types.ts'
import { ApiError } from '../lib/errors.ts'
import { optionalAuth, requireAuth } from '../middleware/auth.ts'
import { handler, ok, param, validate } from '../middleware/validate.ts'
import * as docs from '../services/docs.ts'

export const docsRouter: Router = Router()

/** Signed-in editors see drafts; the public sees published content only. */
const scope = (req: { user?: unknown }) => ({ includeDrafts: Boolean(req.user) })

/**
 * Serialisation options for a request. `drafts` attaches pending, unpublished
 * edits under `node.draft` for a signed-in editor; an anonymous reader gets the
 * published payload unchanged.
 */
const view = (req: { user?: unknown }, body = true) => ({ body, drafts: Boolean(req.user) })

const nodeInput = z.object({
  type: z.enum(['FOLDER', 'PAGE']),
  parentId: z.string().nullish(),
  title: z.string().min(1).max(300),
  slug: z.string().max(200).optional(),
  description: z.string().max(1000).nullish(),
  content: z.string().nullish(),
  metadata: z.record(z.string(), z.unknown()).nullish(),
  status: z.enum(['DRAFT', 'PUBLISHED']).optional(),
})

const nodeUpdate = nodeInput.partial().omit({ type: true, parentId: true })

/* ------------------------------------------------------------------ public */

docsRouter.get(
  '/',
  optionalAuth,
  handler(async (req, res) => {
    const query = z
      .object({
        parentId: z.string().optional(),
        type: z.enum(['FOLDER', 'PAGE']).optional(),
        status: z.enum(['DRAFT', 'PUBLISHED']).optional(),
        root: z.enum(['true', 'false']).optional(),
      })
      .parse(req.query)

    let q = db.from('DocNode').select('*')
    if (query.root === 'true') q = q.is('parentId', null)
    else if (query.parentId) q = q.eq('parentId', query.parentId)
    if (query.type) q = q.eq('type', query.type)
    // Anonymous readers only ever see PUBLISHED nodes: a `status` query param
    // must not let them list unpublished drafts. Editors may filter freely.
    const status = scope(req).includeDrafts ? query.status : 'PUBLISHED'
    if (status) q = q.eq('status', status)

    const nodes = await many<DocNode>(
      q.order('order', { ascending: true }).order('title', { ascending: true }),
    )
    return ok(res, nodes.map((n) => docs.serialize(n, { ...view(req), body: false })))
  }),
)

docsRouter.get(
  '/tree',
  optionalAuth,
  handler(async (req, res) => ok(res, (await docs.buildIndex(scope(req))).tree)),
)

/** The whole navigation index in one call: tree, byPath, prev/next, search corpus. */
docsRouter.get(
  '/index',
  optionalAuth,
  handler(async (req, res) => ok(res, await docs.buildIndex(scope(req)))),
)

docsRouter.get(
  '/id/:id',
  optionalAuth,
  handler(async (req, res) => ok(res, await docs.getNode({ id: param(req, 'id') }, scope(req)))),
)

docsRouter.get(
  '/id/:id/revisions',
  requireAuth,
  handler(async (req, res) =>
    ok(
      res,
      await many<Revision & { author: { id: string; name: string; email: string } | null }>(
        db
          .from('Revision')
          .select('*, author:User!Revision_authorId_fkey(id, name, email)')
          .eq('nodeId', param(req, 'id'))
          .order('version', { ascending: false }),
      ),
    ),
  ),
)

/* --------------------------------------------------------------- mutations */

docsRouter.post(
  '/',
  requireAuth,
  validate(nodeInput),
  handler(async (req, res) => {
    const node = await docs.createNode(req.body, req.user!.sub)
    return ok(res, docs.serialize(node, view(req)), 201)
  }),
)

docsRouter.post(
  '/reorder',
  requireAuth,
  validate(z.object({ parentId: z.string().nullish(), ids: z.array(z.string()).min(1) })),
  handler(async (req, res) => {
    const { parentId, ids } = req.body as { parentId?: string | null; ids: string[] }
    const siblings = await docs.reorder(parentId ?? null, ids)
    return ok(res, siblings.map((n) => docs.serialize(n, { ...view(req), body: false })))
  }),
)

docsRouter.put(
  '/:id',
  requireAuth,
  validate(nodeUpdate),
  handler(async (req, res) =>
    ok(res, docs.serialize(await docs.updateNode(param(req, 'id'), req.body, req.user!.sub), view(req))),
  ),
)

docsRouter.delete(
  '/:id',
  requireAuth,
  handler(async (req, res) => {
    await docs.deleteNode(param(req, 'id'))
    return ok(res, { deleted: true })
  }),
)

/** Promotes any pending draft onto the live columns and makes the node public. */
docsRouter.post(
  '/:id/publish',
  requireAuth,
  handler(async (req, res) =>
    ok(res, docs.serialize(await docs.publishNode(param(req, 'id'), req.user!.sub), view(req))),
  ),
)

docsRouter.post(
  '/:id/unpublish',
  requireAuth,
  handler(async (req, res) => ok(res, docs.serialize(await docs.unpublishNode(param(req, 'id')), view(req)))),
)

/** Throws away pending edits; the published version is left untouched. */
docsRouter.post(
  '/:id/discard-draft',
  requireAuth,
  handler(async (req, res) => ok(res, docs.serialize(await docs.discardDraft(param(req, 'id')), view(req)))),
)

docsRouter.post(
  '/:id/move',
  requireAuth,
  validate(z.object({ parentId: z.string().nullish(), order: z.number().int().min(0).optional() })),
  handler(async (req, res) => {
    const { parentId, order } = req.body as { parentId?: string | null; order?: number }
    return ok(res, docs.serialize(await docs.moveNode(param(req, 'id'), parentId ?? null, order), view(req)))
  }),
)

/* ---------------------------------------------------------- path lookup */

/**
 * Catch-all, registered last: `GET /api/docs/part-i-home/overview` and
 * `GET /api/docs/overview` both resolve. A single segment is tried as a
 * globally unique slug first, which keeps the documented `/api/docs/:slug`
 * shape working for flat pages.
 */
docsRouter.get(
  '/*slug',
  optionalAuth,
  handler(async (req, res) => {
    const segments = param(req, 'slug').split('/').filter(Boolean)
    const path = `${docs.ROOT_PATH}/${segments.join('/')}`
    const opts = scope(req)

    try {
      return ok(res, await docs.getNode({ path }, opts))
    } catch (err) {
      if (segments.length !== 1) throw err
      let q = db.from('DocNode').select('*').eq('slug', segments[0]!)
      if (!opts.includeDrafts) q = q.eq('status', 'PUBLISHED')
      const match = await maybe<DocNode>(q.limit(1).maybeSingle())
      if (!match) throw ApiError.notFound('DOCUMENT_NOT_FOUND', 'Documentation page not found')
      return ok(res, await docs.getNode({ id: match.id }, opts))
    }
  }),
)
