import { z } from 'zod'

/**
 * Every configuration value the app reads, validated once at boot.
 *
 * Values arrive from the real environment; `--env-file` loads `.env` in dev
 * (see package.json scripts), so there is no dotenv dependency.
 */
const schema = z.object({
  NODE_ENV: z.enum(['development', 'test', 'production']).default('development'),
  PORT: z.coerce.number().int().positive().default(4000),
  SUPABASE_URL: z.string().url(),
  /**
   * Server-side key. Required, and never sent to the browser: the backend is
   * the only trusted caller, and the publishable key cannot read these tables
   * (row level security is on with no policies) nor be trusted with writes.
   */
  SUPABASE_SERVICE_ROLE_KEY: z.string().min(20),
  JWT_SECRET: z.string().min(16, 'JWT_SECRET must be at least 16 characters'),
  JWT_EXPIRES_IN: z.string().default('12h'),
  FRONTEND_URL: z.string().default('http://localhost:5173'),
  UPLOAD_DIR: z.string().default('./uploads'),
  UPLOAD_BASE_URL: z.string().default('http://localhost:4000/uploads'),
  MAX_UPLOAD_MB: z.coerce.number().int().positive().default(50),
})

const parsed = schema.safeParse(process.env)
if (!parsed.success) {
  const issues = parsed.error.issues.map((i) => `  ${i.path.join('.')}: ${i.message}`)
  throw new Error(`Invalid environment configuration:\n${issues.join('\n')}`)
}

const origins = parsed.data.FRONTEND_URL.split(',').map((s) => s.trim()).filter(Boolean)

/**
 * CORS allow-list test.
 *
 * An entry is either an exact origin (`https://docs.example.com`) or, when it
 * starts with a dot, a domain suffix (`.trycloudflare.com`) matching any
 * subdomain of it over https. The suffix form exists because Cloudflare Quick
 * Tunnels mint a fresh random hostname on every restart, so no exact origin
 * would survive a reload; it mirrors the `allowedHosts` convention already used
 * in the frontend's vite.config.ts.
 *
 * Suffix entries are a development convenience and deliberately absent from the
 * default configuration: with `credentials: true`, a suffix widens the trusted
 * set to every tunnel on that domain, including other people's. Name the exact
 * origin for a named tunnel or production hostname.
 */
export function isAllowedOrigin(origin: string): boolean {
  return origins.some((allowed) =>
    allowed.startsWith('.')
      ? origin.startsWith('https://') && new URL(origin).hostname.endsWith(allowed)
      : allowed === origin,
  )
}

export const env = {
  ...parsed.data,
  isProduction: parsed.data.NODE_ENV === 'production',
  /** CORS allow-list. FRONTEND_URL may hold a comma-separated list. */
  origins,
}
