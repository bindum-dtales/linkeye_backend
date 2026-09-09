import { createApp } from './app.ts'
import { env } from './config/env.ts'

const server = createApp().listen(env.PORT, () => {
  console.log(`LinkEye docs API listening on http://localhost:${env.PORT} (${env.NODE_ENV})`)
})

for (const signal of ['SIGINT', 'SIGTERM'] as const) {
  process.on(signal, () => {
    // No pool to drain: the Supabase client is stateless HTTP.
    server.close(() => process.exit(0))
  })
}
