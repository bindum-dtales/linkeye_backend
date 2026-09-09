import { Router } from 'express'
import { z } from 'zod'
import { db, many, maybe, newId, now, one } from '../lib/db.ts'
import type { Media } from '../lib/types.ts'
import { ApiError } from '../lib/errors.ts'
import { requireAuth } from '../middleware/auth.ts'
import { handler, ok, param } from '../middleware/validate.ts'
import { publicUrl, removeFile, upload } from '../lib/storage.ts'

export const mediaRouter: Router = Router()

// Uploaded files are readable by the public portal; managing them is not.
mediaRouter.use(requireAuth)

mediaRouter.get(
  '/',
  handler(async (req, res) => {
    const { type, take = '50', skip = '0' } = z
      .object({ type: z.string().optional(), take: z.string().optional(), skip: z.string().optional() })
      .parse(req.query)

    const limit = Math.min(Number(take) || 50, 200)
    const offset = Number(skip) || 0
    // `count: 'exact'` rides along with the page, so this stays a single query.
    let q = db.from('Media').select('*', { count: 'exact' })
    if (type) q = q.like('mimeType', `${type}%`)

    const { data, count, error } = await q
      .order('createdAt', { ascending: false })
      .range(offset, offset + limit - 1)
    if (error) throw new Error(`Database error: ${error.message}`)
    return ok(res, { items: (data ?? []) as Media[], total: count ?? 0 })
  }),
)

mediaRouter.post(
  '/',
  upload.single('file'),
  handler(async (req, res) => {
    if (!req.file) throw ApiError.badRequest('NO_FILE', 'No file was uploaded under field "file"')
    const stamp = now()
    const media = await one<Media>(
      db
        .from('Media')
        .insert({
          id: newId(),
          filename: req.file.filename,
          originalName: req.file.originalname,
          mimeType: req.file.mimetype,
          size: req.file.size,
          url: publicUrl(req.file.filename),
          alt: typeof req.body?.alt === 'string' ? req.body.alt : null,
          uploaderId: req.user!.sub,
          createdAt: stamp,
          updatedAt: stamp,
        })
        .select('*')
        .single(),
    )
    return ok(res, media, 201)
  }),
)

/** Metadata edit, or a replace when a new file rides along. */
mediaRouter.put(
  '/:id',
  upload.single('file'),
  handler(async (req, res) => {
    const existing = await maybe<Media>(
      db.from('Media').select('*').eq('id', param(req, 'id')).maybeSingle(),
    )
    if (!existing) throw ApiError.notFound('MEDIA_NOT_FOUND', 'Media item not found')

    const replacement = req.file
    const media = await one<Media>(
      db
        .from('Media')
        .update({
          ...(typeof req.body?.alt === 'string' ? { alt: req.body.alt } : {}),
          ...(replacement
            ? {
                filename: replacement.filename,
                originalName: replacement.originalname,
                mimeType: replacement.mimetype,
                size: replacement.size,
                url: publicUrl(replacement.filename),
              }
            : {}),
          updatedAt: now(),
        })
        .eq('id', existing.id)
        .select('*')
        .single(),
    )
    // Only drop the old bytes once the row points at the new ones.
    if (replacement) removeFile(existing.filename)
    return ok(res, media)
  }),
)

mediaRouter.delete(
  '/:id',
  handler(async (req, res) => {
    const existing = await maybe<Media>(
      db.from('Media').select('*').eq('id', param(req, 'id')).maybeSingle(),
    )
    if (!existing) throw ApiError.notFound('MEDIA_NOT_FOUND', 'Media item not found')
    await maybe(db.from('Media').delete().eq('id', existing.id).select('id').maybeSingle())
    removeFile(existing.filename)
    return ok(res, { deleted: true })
  }),
)
