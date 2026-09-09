/**
 * Media storage seam.
 *
 * Everything that touches bytes on disk lives here: swapping in S3/GCS later
 * means reimplementing these three functions plus the multer engine, and
 * nothing above this file changes. Binary never goes into Postgres — the
 * database holds only the metadata row.
 */
import fs from 'node:fs'
import path from 'node:path'
import crypto from 'node:crypto'
import multer from 'multer'
import { env } from '../config/env.ts'
import { ApiError } from './errors.ts'

export const uploadRoot = path.resolve(env.UPLOAD_DIR)
fs.mkdirSync(uploadRoot, { recursive: true })

const ALLOWED_MIME = new Set([
  'image/png', 'image/jpeg', 'image/gif', 'image/webp', 'image/svg+xml', 'image/avif',
  'video/mp4', 'video/webm', 'video/quicktime',
  'application/pdf', 'text/plain', 'text/csv', 'application/zip',
  'application/msword',
  'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
  'application/vnd.ms-excel',
  'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
])

/** Random name + original extension: no user string ever becomes a filesystem path. */
function safeName(originalName: string): string {
  const ext = path.extname(originalName).toLowerCase().slice(0, 10).replace(/[^.a-z0-9]/g, '')
  return crypto.randomUUID() + ext
}

export const upload = multer({
  storage: multer.diskStorage({
    destination: (_req, _file, cb) => cb(null, uploadRoot),
    filename: (_req, file, cb) => cb(null, safeName(file.originalname)),
  }),
  limits: { fileSize: env.MAX_UPLOAD_MB * 1024 * 1024, files: 1 },
  fileFilter: (_req, file, cb) => {
    if (!ALLOWED_MIME.has(file.mimetype)) {
      cb(ApiError.badRequest('UNSUPPORTED_MEDIA_TYPE', `File type ${file.mimetype} is not allowed`))
      return
    }
    cb(null, true)
  },
})

export const publicUrl = (filename: string) => `${env.UPLOAD_BASE_URL.replace(/\/$/, '')}/${filename}`

export function removeFile(filename: string): void {
  // Resolve and confine to the upload root so a stored name can never escape it.
  const target = path.resolve(uploadRoot, path.basename(filename))
  if (!target.startsWith(uploadRoot + path.sep)) return
  fs.rmSync(target, { force: true })
}
