import { Router } from 'express'
import rateLimit from 'express-rate-limit'
import { z } from 'zod'
import { db, iso, maybe } from '../lib/db.ts'
import type { User } from '../lib/types.ts'
import { signToken, verifyPassword } from '../lib/auth.ts'
import { ApiError } from '../lib/errors.ts'
import { requireAuth } from '../middleware/auth.ts'
import { handler, ok, validate } from '../middleware/validate.ts'
import { env } from '../config/env.ts'

export const authRouter: Router = Router()

const loginLimiter = rateLimit({
  windowMs: 15 * 60 * 1000,
  limit: 10,
  standardHeaders: true,
  legacyHeaders: false,
  message: { success: false, error: { code: 'RATE_LIMITED', message: 'Too many login attempts' } },
})

const loginSchema = z.object({
  email: z.string().email(),
  password: z.string().min(1),
})

authRouter.post(
  '/login',
  loginLimiter,
  validate(loginSchema),
  handler(async (req, res) => {
    const { email, password } = req.body as z.infer<typeof loginSchema>
    const user = await maybe<User>(
      db.from('User').select('*').eq('email', email.toLowerCase()).maybeSingle(),
    )
    // Same response for unknown email and wrong password — no account enumeration.
    if (!user || !(await verifyPassword(password, user.passwordHash))) {
      throw ApiError.unauthorized('Invalid email or password')
    }

    const token = signToken({ sub: user.id, email: user.email, role: user.role })
    // The admin UI authenticates with the Bearer token in the response body;
    // this cookie is the alternative the auth middleware also accepts. Behind a
    // TLS-terminating proxy (Cloudflare Tunnel) the portal and the API sit on
    // different hostnames, and a Lax cookie is never sent cross-site — so on a
    // secure request it is issued as `None; Secure`, which requires HTTPS.
    // `req.secure` reads X-Forwarded-Proto, which is why `trust proxy` is set.
    // Plain local HTTP keeps the stricter Lax default.
    res.cookie('token', token, {
      httpOnly: true,
      ...(req.secure ? { sameSite: 'none' as const, secure: true } : { sameSite: 'lax' as const, secure: env.isProduction }),
      maxAge: 12 * 60 * 60 * 1000,
    })
    return ok(res, {
      token,
      user: { id: user.id, email: user.email, name: user.name, role: user.role },
    })
  }),
)

authRouter.post('/logout', (_req, res) => {
  res.clearCookie('token')
  res.json({ success: true, data: { loggedOut: true } })
})

authRouter.get(
  '/me',
  requireAuth,
  handler(async (req, res) => {
    const user = await maybe<Pick<User, 'id' | 'email' | 'name' | 'role' | 'createdAt'>>(
      db.from('User').select('id, email, name, role, createdAt').eq('id', req.user!.sub).maybeSingle(),
    )
    if (!user) throw ApiError.unauthorized('Account no longer exists')
    return ok(res, { ...user, createdAt: iso(user.createdAt) })
  }),
)
