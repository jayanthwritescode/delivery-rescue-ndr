import { serve } from '@hono/node-server'
import { serveStatic } from '@hono/node-server/serve-static'
import { config } from 'dotenv'
import { local } from './db/local.js'
import { application } from './app.js'

config({ quiet: true })
process.umask(0o077)
const db = local(process.env.DATABASE_PATH || '.local/relay.sqlite')
const { app, tick } = application(db, process.env)
app.use('*', serveStatic({ root: './dist/client' }))
app.get('*', serveStatic({ path: './dist/client/index.html' }))
serve(
  { fetch: app.fetch, port: Number(process.env.PORT) || 3000, hostname: process.env.HOST || '127.0.0.1' },
  (info) => console.log('Relay listening on port ' + info.port),
)
let busy = false
async function run() {
  if (busy) return
  busy = true
  try {
    await tick()
  } catch {
    console.error('Maintenance will retry')
  } finally {
    busy = false
  }
}
void run()
setInterval(run, 2000).unref()
