import { Hono, type Context as Http } from 'hono'
import { bodyLimit } from 'hono/body-limit'
import { HTTPException } from 'hono/http-exception'
import { z } from 'zod'
import { Store, type Conversation } from './db/store.js'
import type { Sql } from './db/sql.js'
import type { Chat } from './web-api.js'
import { TmsClient, TmsError } from './integrations/tms-client.js'
import { Conflict, Desk, type ClientFactory } from './services/orchestrator.js'
import { dashboard, detail, rates } from './services/metrics.js'
import { Ingestion } from './services/ingestion.js'
import { fingerprint } from './services/privacy.js'

const start = z.strictObject({
  awb: z.string().regex(/^[\w-]{1,100}$/),
  tms_api_key: z
    .string()
    .min(1)
    .max(512)
    .regex(/^[\x21-\x7e]+$/),
})
const inbound = z.strictObject({ text: z.string().trim().min(1).max(2000) })
const brand = z.string().trim().min(1).max(100)
const config = z.strictObject({
  tone: z.enum(['friendly', 'formal']),
  languages: z
    .array(z.enum(['en', 'hi', 'hinglish', 'ta']))
    .min(1)
    .max(4),
  actions: z.array(z.enum(['reattempt', 'prepaid', 'address_update', 'rto'])).max(4),
  reminderMinutes: z.number().int().min(1).max(1440),
  escalationMinutes: z.number().int().min(1).max(1440),
})
const opaque = z.string().regex(/^[a-f0-9]{64}$/)
const messages = (texts: string[]) => texts.filter(Boolean).map((text) => ({ text }))
async function chat(c: Conversation, store: Store): Promise<Chat> {
  const { messages, ndr, state, owner } = c.data
  const { actions } = await store.config(c.tenant, ndr.brand)
  return {
    allowed: actions,
    date: state.date,
    slot: state.slot,
    messages,
    brand: ndr.brand,
    awb: ndr.awb,
    reason: ndr.reason_code,
    language: state.language,
    phase: state.phase,
    owner,
  }
}
function required<T>(value: T | undefined | null): T {
  if (value == null) throw new HTTPException(404)
  return value
}
export type Env = Record<string, string | undefined>
export function application(
  db: Sql,
  env: Env,
  opts: { client?: ClientFactory; now?: () => number; defer?: (work: Promise<unknown>) => void } = {},
) {
  const app = new Hono()
  const store = new Store(db, env.RELAY_SECRET ?? '', env.SANDBOX_SHARED_PHONE_DIGEST)
  const desk = new Desk(
    store,
    opts.client ?? ((key, onRetry, beforeWrite) => new TmsClient(key, { db, onRetry, beforeWrite })),
    opts.now,
  )
  const costs = rates(env)
  let ready: Promise<Ingestion> | undefined
  async function init() {
    if (!env.TMS_API_KEY) throw new HTTPException(503)
    const tenant = await store.tenant('demo', env.TMS_API_KEY)
    return new Ingestion(
      desk,
      tenant,
      Math.max(1, Number(env.POLL_MINUTES) || 15),
      env.EXCLUDE_AWBS?.split(','),
    )
  }
  const demo = () => (ready ??= init())
  async function lookup(h: Http, field: 'id' | 'token' = 'id') {
    const { tenant } = await demo()
    return required(await store.lookup(field + '=? AND tenant=?', opaque.parse(h.req.param(field)), tenant))
  }
  async function tick() {
    const sync = env.TMS_API_KEY ? await demo() : null
    const [, reminders] = await Promise.all([desk.recover(), desk.reminders(), sync?.step()])
    return reminders || !!(sync && (await sync.status()).running)
  }
  const defer = (p: Promise<unknown>) => {
    const handled = p.catch(() => console.error('Background maintenance deferred'))
    if (opts.defer) opts.defer(handled)
  }

  app.onError((error, h) => {
    if (error instanceof HTTPException) return h.json({ error: 'Request unavailable' }, error.status)
    if (error instanceof z.ZodError || error instanceof SyntaxError)
      return h.json({ error: 'Invalid request' }, 400)
    if (error instanceof Conflict) return h.json({ error: error.message }, 409)
    if (error instanceof TmsError)
      return h.json(
        { error: 'TMS request failed' },
        error.status === 401 ? 401 : error.status === 429 ? 429 : 502,
      )
    console.error('Relay processing error', error.name)
    return h.json({ error: 'Unable to process request' }, 500)
  })
  app.use(
    '/api/*',
    bodyLimit({ maxSize: 16384, onError: (h) => h.json({ error: 'Request too large' }, 413) }),
  )
  app.use('/api/*', async (h, next) => {
    h.header('Cache-Control', 'no-store')
    h.header('Referrer-Policy', 'no-referrer')
    h.header('X-Content-Type-Options', 'nosniff')
    if (h.req.method === 'POST') {
      if (!h.req.header('content-type')?.toLowerCase().startsWith('application/json'))
        throw new HTTPException(415)
      if (h.req.header('sec-fetch-site') === 'cross-site') throw new HTTPException(403)
      const now = desk.now()
      const who = await fingerprint(
        (h.req.header('cf-connecting-ip') ?? 'local') + ':' + Math.floor(now / 60000),
      )
      const [, hit] = await db.batch([
        ['DELETE FROM requests WHERE expires<?', now],
        [
          `INSERT INTO requests VALUES (?,?,1) ON CONFLICT(bucket) DO UPDATE SET hits=hits+1 WHERE hits<240`,
          who,
          now + 60000,
        ],
      ])
      if (!hit) throw new HTTPException(429)
    }
    await next()
  })
  app.get('/api/health', async (h) => {
    await db.first('SELECT id FROM tenants LIMIT 1')
    return h.json({ ok: true, version: env.BUILD_SHA ?? 'local' })
  })
  // This trigger has no user-supplied target, key, shipment or clock. Server
  // time, existing due records and SQL leases limit what a wake-up can do.
  app.post('/api/maintenance', async (h) => {
    z.strictObject({}).parse(await h.req.json())
    const now = desk.now()
    const hit = await db.run(
      'INSERT OR IGNORE INTO requests VALUES (?,?,1)',
      'wake:' + Math.floor(now / 3000),
      now + 60000,
    )
    return h.json({ more: hit ? await tick() : false })
  })
  if (env.ENABLE_EVAL === 'true') {
    app.post('/api/eval/conversations', async (h) => {
      const { awb, tms_api_key: key } = start.parse(await h.req.json())
      const tenant = await store.identity('eval', key)
      let c = await store.lookup('tenant=? AND awb=?', tenant, awb)
      if (!c) {
        const ndr = required(await desk.client(key).find(awb))
        await store.tenant('eval', key)
        await desk.ingest(tenant, [ndr])
        c = required(await store.lookup('tenant=? AND awb=?', tenant, awb))
      }
      const silent = c.data.state.phase === 'OPTED_OUT' || (await store.suppressed(c))
      return h.json({ conversation_id: c.id, messages: messages(silent ? [] : [c.data.messages[0].text]) })
    })
    app.post('/api/eval/conversations/:id/messages', async (h) => {
      const id = opaque.parse(h.req.param('id'))
      const { text } = inbound.parse(await h.req.json())
      required(
        await db.first(
          `SELECT c.id FROM conversations c JOIN tenants t ON t.id=c.tenant WHERE c.id=? AND t.purpose='eval'`,
          id,
        ),
      )
      const request = h.req.header('Idempotency-Key')
      return h.json({
        messages: messages(await desk.turn(id, text, request ? await fingerprint(request) : undefined)),
      })
    })
  }
  app.get('/api/desk', async (h) => {
    const sync = await demo()
    const data = await dashboard(sync, h.req.query(), costs)
    if (opts.defer) defer(tick())
    return h.json(data)
  })
  app.post('/api/sync', async (h) => {
    const sync = await demo()
    defer(sync.step(true))
    return h.json({ ok: true })
  })
  app.post('/api/demo', async (h) => {
    const { reason, language } = z
      .strictObject({
        reason: z.enum([
          'ADDRESS_ISSUE',
          'CUSTOMER_NOT_REACHABLE',
          'COD_NOT_READY',
          'FUTURE_DELIVERY_REQUESTED',
          'CUSTOMER_REFUSED',
        ]),
        language: z.enum(['en', 'hinglish', 'hi', 'ta']),
      })
      .parse(await h.req.json())
    const now = desk.now()
    const hit = await db.run(
      `INSERT INTO requests VALUES (?,?,1)
      ON CONFLICT(bucket) DO UPDATE SET hits=hits+1 WHERE hits<6`,
      'demo:' + Math.floor(now / 60000),
      now + 60000,
    )
    if (!hit) throw new HTTPException(429)
    const { tenant } = await demo()
    const client = desk.client(await store.key(tenant))
    if (!client.create) throw new HTTPException(503)
    const ndr = await client.create(reason, language)
    await desk.ingest(tenant, [ndr])
    const c = required(await store.lookup('tenant=? AND ndr=?', tenant, ndr.ndr_id))
    return h.json(await detail(store, c))
  })
  app.get('/api/desk/:id', async (h) => h.json(await detail(store, await lookup(h))))
  app.post('/api/desk/:id/verify', async (h) => {
    const c = await lookup(h)
    await desk.verify(c)
    return h.json(await detail(store, await store.get(c.id)))
  })
  app.post('/api/desk/:id/owner', async (h) => {
    const c = await lookup(h)
    const { owner } = z.strictObject({ owner: z.enum(['agent', 'human']) }).parse(await h.req.json())
    await desk.control(c, owner)
    return h.json(await detail(store, c))
  })
  app.post('/api/desk/:id/reply', async (h) => {
    const c = await lookup(h)
    const { text } = inbound.parse(await h.req.json())
    await desk.control(c, 'human', text)
    return h.json(await detail(store, c))
  })
  app.get('/api/chat/:token', async (h) => {
    let c = await lookup(h, 'token')
    if (c.due && c.due <= desk.now()) {
      await desk.remind(c.id)
      c = await store.get(c.id)
    }
    return h.json(await chat(c, store))
  })
  app.post('/api/chat/:token', async (h) => {
    const c = await lookup(h, 'token')
    const { text, messageId } = inbound.extend({ messageId: z.uuid().optional() }).parse(await h.req.json())
    await desk.turn(c.id, text, messageId)
    return h.json(await chat(await store.get(c.id), store))
  })
  app.get('/api/settings', async (h) =>
    h.json(await store.config((await demo()).tenant, brand.parse(h.req.query('brand')))),
  )
  app.post('/api/settings', async (h) => {
    const { brand: name, config: settings } = z.strictObject({ brand, config }).parse(await h.req.json())
    const { tenant } = await demo()
    required(
      await db.first('SELECT id FROM conversations WHERE brand=? AND tenant=? LIMIT 1', name, tenant),
    )
    await db.run('INSERT OR REPLACE INTO settings VALUES (?,?,?)', tenant, name, JSON.stringify(settings))
    return h.json(settings)
  })
  app.all('/api/*', (h) => h.json({ error: 'Not found' }, 404))
  return { app, desk, demo, tick }
}
