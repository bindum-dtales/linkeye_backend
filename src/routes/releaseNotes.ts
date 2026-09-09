import { Router } from 'express'
import { z } from 'zod'
import { db, many, maybe, newId, now, one } from '../lib/db.ts'
import type { ReleaseNote } from '../lib/types.ts'
import { ApiError } from '../lib/errors.ts'
import { optionalAuth, requireAuth } from '../middleware/auth.ts'
import { handler, ok, param, validate } from '../middleware/validate.ts'
import { renderMarkdown, slugify } from '../lib/markdown.ts'

export const releaseNotesRouter: Router = Router()

const input = z.object({
  version: z.string().min(1).max(50),
  title: z.string().min(1).max(300),
  slug: z.string().max(200).optional(),
  releasedAt: z.coerce.date().optional(),
  content: z.string().default(''),
  status: z.enum(['DRAFT', 'PUBLISHED']).optional(),
})

async function uniqueSlug(base: string, excludeId?: string): Promise<string> {
  const root = slugify(base) || 'release'
  for (let n = 1; ; n += 1) {
    const candidate = n === 1 ? root : `${root}-${n}`
    const clash = await maybe<ReleaseNote>(
      db.from('ReleaseNote').select('*').eq('slug', candidate).maybeSingle(),
    )
    if (!clash || clash.id === excludeId) return candidate
  }
}

releaseNotesRouter.get(
  '/',
  optionalAuth,
  handler(async (req, res) =>
    ok(
      res,
      await many<ReleaseNote>(
        (req.user
          ? db.from('ReleaseNote').select('*')
          : db.from('ReleaseNote').select('*').eq('status', 'PUBLISHED')
        ).order('releasedAt', { ascending: false }),
      ),
    ),
  ),
)

releaseNotesRouter.get(
  '/:slug',
  optionalAuth,
  handler(async (req, res) => {
    const note = await maybe<ReleaseNote>(
      db.from('ReleaseNote').select('*').eq('slug', param(req, 'slug')).maybeSingle(),
    )
    if (!note || (!req.user && note.status !== 'PUBLISHED')) {
      throw ApiError.notFound('RELEASE_NOTE_NOT_FOUND', 'Release note not found')
    }
    return ok(res, note)
  }),
)

releaseNotesRouter.post(
  '/',
  requireAuth,
  validate(input),
  handler(async (req, res) => {
    const body = req.body as z.infer<typeof input>
    const stamp = now()
    const note = await one<ReleaseNote>(
      db
        .from('ReleaseNote')
        .insert({
          id: newId(),
          version: body.version,
          title: body.title,
          slug: await uniqueSlug(body.slug ?? `${body.version}-${body.title}`),
          releasedAt: (body.releasedAt ?? new Date()).toISOString(),
          content: body.content,
          html: renderMarkdown(body.content),
          status: body.status ?? 'DRAFT',
          publishedAt: body.status === 'PUBLISHED' ? stamp : null,
          createdAt: stamp,
          updatedAt: stamp,
        })
        .select('*')
        .single(),
    )
    return ok(res, note, 201)
  }),
)

releaseNotesRouter.put(
  '/:id',
  requireAuth,
  validate(input.partial()),
  handler(async (req, res) => {
    const body = req.body as Partial<z.infer<typeof input>>
    const existing = await maybe<ReleaseNote>(
      db.from('ReleaseNote').select('*').eq('id', param(req, 'id')).maybeSingle(),
    )
    if (!existing) throw ApiError.notFound('RELEASE_NOTE_NOT_FOUND', 'Release note not found')

    const note = await one<ReleaseNote>(
      db
        .from('ReleaseNote')
        .update({
          ...(body.version !== undefined ? { version: body.version } : {}),
          ...(body.title !== undefined ? { title: body.title } : {}),
          ...(body.releasedAt !== undefined ? { releasedAt: body.releasedAt.toISOString() } : {}),
          ...(body.slug !== undefined ? { slug: await uniqueSlug(body.slug, existing.id) } : {}),
          ...(body.content !== undefined ? { content: body.content, html: renderMarkdown(body.content) } : {}),
          ...(body.status !== undefined
            ? { status: body.status, publishedAt: body.status === 'PUBLISHED' ? (existing.publishedAt ?? now()) : null }
            : {}),
          updatedAt: now(),
        })
        .eq('id', existing.id)
        .select('*')
        .single(),
    )
    return ok(res, note)
  }),
)

for (const [suffix, status] of [['publish', 'PUBLISHED'], ['unpublish', 'DRAFT']] as const) {
  releaseNotesRouter.post(
    `/:id/${suffix}`,
    requireAuth,
    handler(async (req, res) => {
      const existing = await maybe<ReleaseNote>(
        db.from('ReleaseNote').select('*').eq('id', param(req, 'id')).maybeSingle(),
      )
      if (!existing) throw ApiError.notFound('RELEASE_NOTE_NOT_FOUND', 'Release note not found')
      return ok(
        res,
        await one<ReleaseNote>(
          db
            .from('ReleaseNote')
            .update({
              status,
              publishedAt: status === 'PUBLISHED' ? (existing.publishedAt ?? now()) : null,
              updatedAt: now(),
            })
            .eq('id', existing.id)
            .select('*')
            .single(),
        ),
      )
    }),
  )
}

releaseNotesRouter.delete(
  '/:id',
  requireAuth,
  handler(async (req, res) => {
    await maybe(db.from('ReleaseNote').delete().eq('id', param(req, 'id')).select('id').maybeSingle())
    return ok(res, { deleted: true })
  }),
)
