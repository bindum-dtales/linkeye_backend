import { createApp } from './app.ts'
import { env } from './config/env.ts'
import { probeDatabase } from './lib/db.ts'

const server = createApp().listen(env.PORT, () => {
  console.log(`LinkEye docs API listening on http://localhost:${env.PORT} (${env.NODE_ENV})`)
  // Fire-and-forget: the API still starts if the database is down, but the
  // log says so immediately. Does not change any route's response.
  void probeDatabase()
})

for (const signal of ['SIGINT', 'SIGTERM'] as const) {
  process.on(signal, () => {
    // No pool to drain: the Supabase client is stateless HTTP.
    server.close(() => process.exit(0))
  })
}
