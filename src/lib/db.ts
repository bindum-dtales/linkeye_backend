/**
 * Supabase data access.
 *
 * Replaces the Prisma client. Everything the app knows about talking to the
 * database goes through the `db` handle and the helpers below; no other module
 * imports `@supabase/supabase-js`.
 *
 * Two behaviours differ from Prisma and are normalised here so callers do not
 * have to think about them:
 *
 *   1. PostgREST returns `{ data, error }` instead of throwing. `one`, `maybe`
 *      and `many` turn a driver error into a thrown ApiError.
 *   2. Timestamps come back as strings, and `timestamp(3)` carries no zone
 *      marker, so `new Date(...)` would read them as local time. `iso()`
 *      stamps them as UTC, which is how they were written.
 */
import { createClient } from '@supabase/supabase-js'
import crypto from 'node:crypto'
import { env } from '../config/env.ts'

export const db = createClient(env.SUPABASE_URL, env.SUPABASE_SERVICE_ROLE_KEY, {
  auth: { persistSession: false, autoRefreshToken: false },
})

/** Host only, so it is safe to log and to include in an operator-facing probe. */
const supabaseHost = (() => {
  try {
    return new URL(env.SUPABASE_URL).host
  } catch {
    return env.SUPABASE_URL
  }
})()

/** Row id. The columns are plain TEXT, so any collision-free string works. */
export const newId = (): string => crypto.randomUUID()

/** `updatedAt` is NOT NULL with no database default — every write sets it. */
export const now = (): string => new Date().toISOString()

/**
 * Postgres `timestamp(3)` arrives as `2026-09-02T13:55:58.181` with no zone.
 * It was written as UTC, so mark it as such before handing it to a Date.
 */
export function iso(value: string | null | undefined): string | null {
  if (!value) return null
  const stamped = /[Z+]|-\d{2}:\d{2}$/.test(value.slice(10)) ? value : `${value}Z`
  return new Date(stamped).toISOString()
}

type Result<T> = { data: T | null; error: { message: string; code?: string; details?: string } | null }

/**
 * A driver-level failure, carrying the Postgres SQLSTATE so the error
 * middleware can keep mapping unique violations to 409 and missing rows to
 * 404 — the status codes the API returned under Prisma.
 */
export class DbError extends Error {
  readonly code: string | undefined
  /**
   * True when the request never reached Postgres at all: DNS failure, refused
   * connection, TLS failure, timeout. Answered with 503 rather than 500.
   */
  readonly unavailable: boolean

  constructor(code: string | undefined, message: string, unavailable = false) {
    super(message)
    this.name = 'DbError'
    this.code = code
    this.unavailable = unavailable
  }
}

/**
 * Transport-level failures. supabase-js surfaces a fetch that cannot complete
 * as `{ message: 'TypeError: fetch failed' }` with an empty `code` — no
 * SQLSTATE, because no statement ran.
 */
const TRANSPORT_FAILURE =
  /fetch failed|ENOTFOUND|EAI_AGAIN|ECONNREFUSED|ECONNRESET|ETIMEDOUT|EHOSTUNREACH|ENETUNREACH|socket hang up|certificate|TLS|aborted|timeout/i

export function fail(error: { message: string; code?: string; details?: string }): never {
  // A network failure reads only "TypeError: fetch failed"; the real reason
  // (e.g. `getaddrinfo ENOTFOUND <host>`) is in details. Hostnames only, no keys.
  const cause = /Caused by: [^\n]*/.exec(error.details ?? '')?.[0]
  const message = cause ? `${error.message} (${cause})` : error.message
  const unavailable = !error.code && TRANSPORT_FAILURE.test(message)
  if (unavailable) {
    console.error(
      `[db] Supabase unreachable at ${supabaseHost}: ${message}. ` +
        'Check SUPABASE_URL, DNS and outbound TLS from this host.',
    )
  }
  throw new DbError(error.code, message, unavailable)
}

/**
 * Boot-time reachability probe, called from server.ts. Only logs, so a database
 * outage is visible in `pm2 logs` the moment the process starts; it never
 * changes what any route (including /api/health) returns.
 */
export async function probeDatabase(): Promise<boolean> {
  const { error } = await db.from('DocNode').select('id').limit(1)
  if (!error) {
    console.log(`[db] connected to ${supabaseHost}`)
    return true
  }
  console.error(`[db] NOT connected to ${supabaseHost}: ${error.message}`)
  return false
}

/**
 * Health-check probe: can this process read from the database right now?
 * Time-boxed so a hung connection cannot hang the health endpoint, and cached
 * briefly so the endpoint cannot be used to hammer the database. Returns only
 * a boolean — callers must not surface the host or the error text publicly.
 */
let lastCheck: { at: number; ok: boolean } | undefined
export async function databaseReachable(timeoutMs = 3000, cacheMs = 10_000): Promise<boolean> {
  if (lastCheck && Date.now() - lastCheck.at < cacheMs) return lastCheck.ok
  let reachable = false
  try {
    const { error } = await db.from('DocNode').select('id').limit(1).abortSignal(AbortSignal.timeout(timeoutMs))
    reachable = !error
  } catch {
    reachable = false
  }
  lastCheck = { at: Date.now(), ok: reachable }
  return reachable
}

/** A query that may legitimately match nothing. */
export async function maybe<T>(query: PromiseLike<Result<T>>): Promise<T | null> {
  const { data, error } = await query
  if (error) fail(error)
  return data
}

/** A query that must match exactly one row. */
export async function one<T>(query: PromiseLike<Result<T>>): Promise<T> {
  const row = await maybe(query)
  if (!row) throw new Error('Expected exactly one row, got none')
  return row
}

/** A list query. Null data is an empty list, never an error. */
export async function many<T>(query: PromiseLike<Result<T[]>>): Promise<T[]> {
  const { data, error } = await query
  if (error) fail(error)
  return data ?? []
}

/**
 * `parentId` is nullable and SQL nulls need `IS NULL`, not `=`. Root-level
 * queries are common enough in the tree code to be worth one helper.
 */
export function byParent<Q>(query: Q, parentId: string | null): Q {
  // Cast rather than constrain: PostgREST's builder type is recursive enough
  // that a structural constraint here sends tsc into a depth blow-up.
  const q = query as { eq(column: string, value: string): Q; is(column: string, value: null): Q }
  return parentId === null ? q.is('parentId', null) : q.eq('parentId', parentId)
}
