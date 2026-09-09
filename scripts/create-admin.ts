/**
 * Creates or resets the admin account from ADMIN_EMAIL / ADMIN_PASSWORD.
 *
 *   npm run create-admin
 */
import { db, newId, now, one } from '../src/lib/db.ts'
import type { User } from '../src/lib/types.ts'
import { hashPassword } from '../src/lib/auth.ts'

const email = (process.env.ADMIN_EMAIL ?? '').toLowerCase()
const password = process.env.ADMIN_PASSWORD ?? ''

if (!email || password.length < 8) {
  console.error('Set ADMIN_EMAIL and an ADMIN_PASSWORD of at least 8 characters.')
  process.exit(1)
}

const passwordHash = await hashPassword(password)
const stamp = now()

// Matches Prisma's upsert-on-email: reset the password of an existing admin,
// otherwise create one. `id` is only consumed on the insert path.
const user = await one<User>(
  db
    .from('User')
    .upsert(
      {
        id: newId(),
        email,
        name: process.env.ADMIN_NAME ?? 'LinkEye Admin',
        passwordHash,
        role: 'ADMIN',
        createdAt: stamp,
        updatedAt: stamp,
      },
      { onConflict: 'email' },
    )
    .select('*')
    .single(),
)

console.log(`✔ Admin ready: ${user.email}`)
