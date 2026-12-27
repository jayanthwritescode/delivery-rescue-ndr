import { application, type Env } from './app.js'
import { remote, type D1 } from './db/sql.js'

declare const BUILD_REVISION: string
declare const STATIC_ASSETS: Record<string, [string, string]>
interface Lifetime {
  waitUntil: (promise: Promise<unknown>) => void
}
type Bindings = { DB: D1; TMS_API_KEY: string; RELAY_SECRET: string; ENABLE_EVAL: string }
function backend(bindings: Bindings, ctx: Lifetime) {
  const { DB, ...runtime } = bindings
  const config: Env = { ...runtime, BUILD_SHA: BUILD_REVISION }
  return application(remote(DB), config, { defer: (p) => ctx.waitUntil(p) })
}

export default {
  async fetch(request: Request, env: Bindings, ctx: Lifetime) {
    const path = new URL(request.url).pathname
    if (path.startsWith('/api/')) return backend(env, ctx).app.fetch(request)
    const entry = path === '/' || path.startsWith('/chat/') ? '/index.html' : path
    if (!Object.hasOwn(STATIC_ASSETS, entry)) return new Response('Not found', { status: 404 })
    const [mime, content] = STATIC_ASSETS[entry]
    const body = Uint8Array.from(atob(content), (x) => x.charCodeAt(0))
    return new Response(body, {
      headers: {
        'Content-Type': mime,
        'Referrer-Policy': 'no-referrer',
        'Cache-Control': entry === '/index.html' ? 'no-store' : 'public, max-age=31536000, immutable',
        'X-Content-Type-Options': 'nosniff',
      },
    })
  },
  async scheduled(_event: unknown, env: Bindings, ctx: Lifetime) {
    await backend(env, ctx).tick()
  },
}
