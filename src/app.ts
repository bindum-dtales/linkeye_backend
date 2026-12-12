import express, { type Express } from 'express'
import cors from 'cors'
import helmet from 'helmet'
import rateLimit from 'express-rate-limit'
import { env, isAllowedOrigin } from './config/env.ts'
import { uploadRoot } from './lib/storage.ts'
import { errorHandler, notFoundHandler } from './middleware/error.ts'
import { authRouter } from './routes/auth.ts'
import { docsRouter } from './routes/docs.ts'
import { mediaRouter } from './routes/media.ts'
import { searchRouter } from './routes/search.ts'
import { releaseNotesRouter } from './routes/releaseNotes.ts'

export function createApp(): Express {
  const app = express()

  app.set('trust proxy', 1)
  // crossOriginResourcePolicy is relaxed so the portal on another origin can
  // load uploaded images; everything else stays at helmet's defaults.
  app.use(helmet({ crossOriginResourcePolicy: { policy: 'cross-origin' } }))
  app.use(
    cors({
      // A disallowed origin is a policy outcome, not a server fault: answer
      // normally but omit `Access-Control-Allow-Origin`, and let the browser
      // enforce the block. Passing an Error here instead surfaces every
      // cross-origin request — preflights included — as a 500.
      origin: (origin, cb) => cb(null, !origin || isAllowedOrigin(origin)),
      credentials: true,
    }),
  )
  app.use(express.json({ limit: '2mb' }))
  app.use(express.urlencoded({ extended: false, limit: '1mb' }))
  app.use(rateLimit({ windowMs: 60_000, limit: 300, standardHeaders: true, legacyHeaders: false }))

  app.get('/api/health', (_req, res) => {
    res.json({ success: true, data: { status: 'ok', uptime: process.uptime() } })
  })

  // Uploaded files share the API's origin. An SVG (or an HTML/JS file with a
  // spoofed MIME type) opened directly must not run script there, where it
  // could call the API with an editor's cookie: `sandbox` gives every upload an
  // opaque origin with scripts disabled. Rendering via <img> is unaffected.
  app.use(
    '/uploads',
    (req, res, next) => {
      // Chrome's PDF viewer refuses to render inside a sandboxed document.
      if (req.path.toLowerCase().endsWith('.pdf')) return next()
      res.setHeader(
        'Content-Security-Policy',
        "default-src 'none'; img-src 'self' data:; style-src 'unsafe-inline'; font-src 'self' data:; media-src 'self'; sandbox",
      )
      next()
    },
    express.static(uploadRoot, { maxAge: '7d', index: false, dotfiles: 'deny' }),
  )

  app.use('/api/auth', authRouter)
  app.use('/api/docs', docsRouter)
  app.use('/api/media', mediaRouter)
  app.use('/api/search', searchRouter)
  app.use('/api/release-notes', releaseNotesRouter)

  app.use(notFoundHandler)
  app.use(errorHandler)
  return app
}
