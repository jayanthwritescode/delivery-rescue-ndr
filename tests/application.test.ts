import { afterEach, describe, expect, it, vi } from 'vitest'
import { application } from '../src/app.js'
import { local } from '../src/db/local.js'
import { type Ndr, type Tms, defaults } from '../src/domain/types.js'
import { opaque, preview, redact, vault } from '../src/services/privacy.js'
import type { Dashboard, Detail } from '../src/web-api.js'

const fixture: Ndr = {
  ndr_id: 'incident-1',
  awb: 'sample-1',
  brand: 'Trace',
  reason_code: 'CUSTOMER_NOT_REACHABLE',
  customer: { name: 'Sample Name', phone: '0000000000', preferred_language: null },
  address: { line1: 'Private apartment', city: 'Bengaluru', pincode: '560038' },
  attempted_at: '2026-02-10T08:00:00Z',
  attempt_no: 1,
  courier_remark: 'No answer',
  payment_mode: 'COD',
  cod_amount: 330,
}
const close: (() => void)[] = []
afterEach(() => {
  for (const fn of close.splice(0)) fn()
})
function environment(enabled = true) {
  const db = local()
  close.push(db.close)
  const env = { RELAY_SECRET: opaque(), TMS_API_KEY: 'demo-account', ENABLE_EVAL: String(enabled) }
  let time = Date.parse(fixture.attempted_at)
  const seen: string[] = []
  const mutations: { key: string; awb: string; type: string; operation: string }[] = []
  const page = vi.fn<Tms['page']>().mockResolvedValue({ items: [fixture], next: null })
  const clients = (key: string): Tms => ({
    page,
    async find(awb) {
      seen.push(key + '|' + awb)
      return awb === fixture.awb ? fixture : null
    },
    async applied() {
      return false
    },
    async serviceable(pin) {
      return pin === '560038'
    },
    async write(awb, action, operation) {
      mutations.push({ key, awb, type: action.type, operation })
    },
  })
  const start = () => application(db, env, { client: clients, now: () => time })
  const { app, desk, demo } = start()
  function post(url: string, body: unknown, server = app, headers: Record<string, string> = {}) {
    return server.request(url, {
      method: 'POST',
      headers: { 'content-type': 'application/json', ...headers },
      body: JSON.stringify(body),
    })
  }
  async function row() {
    const dashboard = (await (await app.request('/api/desk')).json()) as Dashboard
    return (await (await app.request('/api/desk/' + dashboard.rows[0].id)).json()) as Detail
  }
  return {
    app,
    db,
    desk,
    demo,
    start,
    post,
    seen,
    page,
    mutations,
    row,
    move: (minutes: number) => {
      time += minutes * 60000
    },
  }
}
const path = '/api/eval/conversations'
const request = (key: string) => ({ awb: fixture.awb, tms_api_key: key })
describe('anonymous evaluation API', () => {
  it('matches exact JSON, binds one key per opaque ID across app instances and isolates from the desk', async () => {
    const { app, post, start, seen, page, db, mutations } = environment()
    const one = await post(path, request('first-evaluator'))
    expect(one.status).toBe(200)
    expect(one.headers.get('content-type')).toMatch(/^application\/json/)
    const a = (await one.json()) as { conversation_id: string }
    expect(a).toStrictEqual({
      conversation_id: expect.stringMatching(/^[a-f0-9]{64}$/),
      messages: [{ text: expect.stringContaining('Trace') }],
    })
    const b = (await (await post(path, request('next-evaluator'))).json()) as typeof a
    expect(b.conversation_id).not.toEqual(a.conversation_id)
    expect(seen).toEqual(['first-evaluator|sample-1', 'next-evaluator|sample-1'])
    expect(page).not.toHaveBeenCalled()
    expect(JSON.stringify(await db.all('SELECT * FROM tenants'))).not.toContain('evaluator')
    expect((await app.request('/api/desk/' + a.conversation_id)).status).toBe(404)
    expect((await app.request('/api/chat/' + a.conversation_id)).status).toBe(404)
    const send = async (id: string, text: string) => {
      const response = await post(path + '/' + id + '/messages', { text }, start().app)
      expect(response.status).toBe(200)
      return response.json()
    }
    expect(await send(b.conversation_id, 'Tomorrow evening')).toStrictEqual({
      messages: [{ text: expect.stringMatching(/2026-02-11.*evening/i) }],
    })
    expect(mutations).toEqual([])
    expect(await send(b.conversation_id, 'Yes')).toStrictEqual({ messages: [{ text: expect.any(String) }] })
    expect(await send(a.conversation_id, 'STOP')).toStrictEqual({
      messages: [{ text: expect.any(String) }],
    })
    expect(await send(a.conversation_id, 'Hello')).toStrictEqual({ messages: [] })
    expect(await (await post(path, request('first-evaluator'))).json()).toStrictEqual({
      conversation_id: a.conversation_id,
      messages: [],
    })
    expect(mutations.map((m) => [m.key, m.type])).toEqual([
      ['next-evaluator', 'reattempt'],
      ['first-evaluator', 'opt_out'],
    ])
    expect(((await (await app.request('/api/desk')).json()) as Dashboard).metrics.total).toBe(0)
  })
  it('validates requests, never falls back to demo credentials, and respects ENABLE_EVAL', async () => {
    const { post, seen } = environment()
    expect((await post(path, { awb: fixture.awb })).status).toBe(400)
    expect((await post(path, { ...request('secret'), awb: '../shipments' })).status).toBe(400)
    expect(seen).toEqual([])
    expect((await post(path, { ...request('secret'), awb: 'absent' })).status).toBe(404)
    expect((await environment(false).post(path, request('test'))).status).toBe(404)
  })
})

describe('durable conversation ownership and ingestion', () => {
  it('advances only server-due work on scheduled wake-up', async () => {
    const { post, move, page, row } = environment()
    expect((await post('/api/maintenance', { now: 9999999999999 })).status).toBe(400)
    expect((await post('/api/maintenance', {})).status).toBe(200)
    await post('/api/maintenance', {})
    expect(page).toHaveBeenCalledTimes(1)
    expect((await row()).messages).toHaveLength(1)
    move(30)
    await post('/api/maintenance', {})
    expect((await row()).messages).toHaveLength(2)
  })
  it('handles repeated event deliveries and restarts a cursor without duplicating outreach', async () => {
    const { page, demo, desk, move, start, app } = environment()
    const other = { ...fixture, ndr_id: 'n2', awb: 'a2' }
    page
      .mockResolvedValueOnce({ items: [fixture, fixture], next: 4 })
      .mockResolvedValueOnce({ items: [fixture, other], next: null })
    const job = await demo()
    await Promise.all([job.step(), job.step()])
    expect(page).toHaveBeenCalledOnce()
    expect(await desk.ingest(job.tenant, [fixture])).toBe(0)
    move(1)
    const after = await start().demo()
    await after.step()
    expect(page.mock.calls).toEqual([[1], [4]])
    const data = (await (await app.request('/api/desk')).json()) as Dashboard
    expect(data.count).toEqual(2)
    expect(data.metrics.contacted).toBe(2)
    expect(data.sync.running).toBe(false)
    expect(JSON.stringify(data)).not.toMatch(/Sample Name|0000000000|Private apartment/)
  })
  it('sends only one reminder across parallel timers and escalates after the second deadline', async () => {
    const { desk, demo, row, move, start } = environment()
    await (await demo()).step()
    move(29)
    await desk.reminders()
    expect((await row()).messages).toHaveLength(1)
    move(1)
    await Promise.all([desk.reminders(), start().desk.reminders()])
    expect((await row()).messages).toHaveLength(2)
    move(59)
    await desk.reminders()
    expect((await row()).phase).not.toBe('ESCALATED')
    move(1)
    await start().desk.reminders()
    move(120)
    await desk.reminders()
    expect(await row()).toMatchObject({ attention: true, phase: 'ESCALATED', reminderCount: 1 })
    expect((await row()).messages).toHaveLength(2)
  })
  it('cancels reminders on customer reply, deduplicates messages and requires fresh confirmation after takeover', async () => {
    const { desk, demo, row, post, move, mutations } = environment()
    await (await demo()).step()
    const { id, token } = await row()
    const chat = '/api/chat/' + token
    const text = { text: 'Tomorrow morning', messageId: crypto.randomUUID() }
    await post(chat, text)
    await post(chat, text)
    move(180)
    await desk.reminders()
    expect((await row()).messages).toHaveLength(3)
    const route = '/api/desk/' + id
    await post(route + '/owner', { owner: 'human' })
    await post(chat, { text: 'Actually evening' })
    expect((await row()).messages.at(-1)?.role).toBe('customer')
    expect((await post(route + '/reply', { text: 'I can offer a discount' })).status).toBe(409)
    expect((await post(route + '/reply', { text: 'I can help with your delivery.' })).status).toBe(200)
    await post(route + '/owner', { owner: 'agent' })
    await post(chat, { text: 'Yes' })
    expect(mutations).toHaveLength(0)
  })
  it('suppresses all contact after STOP during takeover, including repeats and a later NDR', async () => {
    const { desk, demo, row, post, move, start, mutations } = environment()
    const job = await demo()
    await job.step()
    const { id, token } = await row()
    const route = '/api/desk/' + id
    await post(route + '/owner', { owner: 'human' })
    move(45)
    await desk.reminders()
    expect((await row()).messages).toHaveLength(1)
    await post('/api/chat/' + token, { text: 'stop' })
    await start().desk.turn(id, 'Try again')
    expect((await post(route + '/reply', { text: 'Hello' })).status).toBe(409)
    expect(await desk.ingest(job.tenant, [{ ...fixture, ndr_id: 'second', awb: 'another' }])).toBe(0)
    expect((await row()).messages).toHaveLength(3)
    expect(mutations.map((m) => m.type)).toEqual(['opt_out'])
  })
  it('applies brand choices to the agent but never disables STOP', async () => {
    const { demo, post, desk, row, mutations } = environment()
    await (await demo()).step()
    const { id } = await row()
    const settings = { ...defaults, actions: [], languages: ['en'], tone: 'formal', reminderMinutes: 2 }
    expect((await post('/api/settings', { brand: fixture.brand, config: settings })).status).toBe(200)
    await desk.turn(id, 'Pay online')
    expect((await row()).phase).toBe('ESCALATED')
    await desk.turn(id, 'STOP')
    expect(mutations.map((m) => m.type)).toEqual(['opt_out'])
  })
  it('creates a new revision only on a later deliberate and confirmed change', async () => {
    const { demo, row, desk, mutations, app } = environment()
    await (await demo()).step()
    const { id } = await row()
    for (const text of ['Tomorrow evening', 'Yes', 'Yes', 'Actually day after tomorrow morning'])
      await desk.turn(id, text)
    expect(mutations).toHaveLength(1)
    await desk.turn(id, 'Yes')
    expect(new Set(mutations.map((m) => m.operation)).size).toBe(2)
    const data = (await (await app.request('/api/desk')).json()) as Dashboard
    expect(data.metrics).toMatchObject({
      total: 1,
      replied: 1,
      rescued: 1,
      resolved: 1,
      costPerRescue: 0.05,
    })
  })
})
it('redacts secrets, phones and addresses from previews and binds encrypted keys to their tenant', async () => {
  expect(redact('Authorization: Bearer value 0000000000')).not.toMatch(/value|0000000000/)
  expect(preview('Flat 12, Main Street', false)).not.toContain('Main Street')
  const v = vault(opaque())
  const encrypted = await v.seal('first', 'secret-credential')
  expect(await v.open('first', encrypted)).toBe('secret-credential')
  await expect(v.open('second', encrypted)).rejects.toThrow()
})

it('counts two NDRs on a single AWB as one contacted and rescued shipment', async () => {
  const { desk, demo, app, move } = environment()
  const job = await demo()
  await job.step()
  move(4)
  await desk.ingest(job.tenant, [{ ...fixture, ndr_id: 'later-incident', attempt_no: 2 }])
  const c = (await desk.store.lookup('tenant=? AND ndr=?', job.tenant, 'later-incident'))!
  await desk.turn(c.id, 'Pay online')
  await desk.turn(c.id, 'Yes')
  const data = (await (await app.request('/api/desk')).json()) as Dashboard
  expect(data.count).toBe(2)
  expect(data.metrics).toMatchObject({
    total: 1,
    contacted: 1,
    rescued: 1,
    medianMinutes: 4,
    byReason: { CUSTOMER_NOT_REACHABLE: 2 },
    byAction: { prepaid: 1 },
  })
})

it.each(['Tomorrow morning', 'Pay online', 'Flat 5, Rose Street, near Town Hall, PIN 560038'])(
  'deduplicates a replay of the entire confirmed interaction for %s',
  async (text) => {
    const { desk, demo, row, mutations } = environment()
    await (await demo()).step()
    const { id } = await row()
    for (const input of [text, 'Yes', text, 'Yes']) await desk.turn(id, input)
    expect(mutations).toHaveLength(1)
    expect((await row()).operations).toHaveLength(1)
  },
)
it('permits a fresh change back to the original slot after an intervening correction', async () => {
  const { desk, demo, row, mutations } = environment()
  await (await demo()).step()
  const { id } = await row()
  for (const slot of ['morning', 'evening', 'morning']) {
    await desk.turn(id, 'Tomorrow ' + slot)
    expect((await row()).phase).toBe('AWAITING_CONFIRMATION')
    await desk.turn(id, 'Yes')
  }
  expect(new Set(mutations.map((m) => m.operation)).size).toBe(3)
})
