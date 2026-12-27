import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { local } from '../src/db/local.js'
import { Store, type Operation } from '../src/db/store.js'
import type { Ndr, Tms } from '../src/domain/types.js'
import { RateLimiter } from '../src/integrations/rate-limiter.js'
import { TmsClient } from '../src/integrations/tms-client.js'
import { Desk, type ClientFactory } from '../src/services/orchestrator.js'

const ndr: Ndr = {
  awb: 'FIX-1', ndr_id: 'REPORT-1', reason_code: 'CUSTOMER_NOT_REACHABLE',
  customer: { name: 'Fixture', phone: '', preferred_language: 'en' },
  address: { line1: 'Test House', city: 'Bengaluru', pincode: '560038' },
  brand: 'Test', courier_remark: 'No answer', attempt_no: 1,
  attempted_at: '2026-12-27T12:00:00Z', cod_amount: 100, payment_mode: 'COD'
}
const start = Date.parse(ndr.attempted_at)
const secret = '0'.repeat(64)
const tenantKey = 'ledger-fixture'
const cleanup: (() => void)[] = []
afterEach(() => {
  for (const close of cleanup.splice(0).reverse()) close()
})

function signal() {
  let release!: () => void
  const promise = new Promise<void>(resolve => { release = resolve })
  return { promise, release }
}

function fake() {
  return {
    write: vi.fn<Tms['write']>().mockResolvedValue(undefined),
    applied: vi.fn<Tms['applied']>().mockResolvedValue(false),
    page: vi.fn<Tms['page']>(), serviceable: vi.fn<Tms['serviceable']>(), find: vi.fn<Tms['find']>()
  } satisfies Tms
}

function open(path = ':memory:') {
  const db = local(path)
  let closed = false
  const close = () => { if (!closed) db.close(); closed = true }
  cleanup.push(close)
  return { db, close }
}

async function prepare(makeClient: ClientFactory, db = open().db, now = () => start) {
  const store = new Store(db, secret)
  const desk = new Desk(store, makeClient, now)
  const tenant = await store.tenant('demo', tenantKey)
  await desk.ingest(tenant, [ndr])
  const c = (await store.lookup('tenant=?', tenant))!
  await desk.turn(c.id, 'Tomorrow morning')
  const operations = () => db.all<Operation>('SELECT * FROM operations ORDER BY revision')
  return { store, desk, id: c.id, operations }
}

describe('operation ledger', () => {
  it('commits only once for concurrent confirmations and a later repeated confirmation', async () => {
    const tms = fake()
    const { desk, id, operations } = await prepare(() => tms)
    await Promise.all([desk.turn(id, 'Yes', 'one'), desk.turn(id, 'Yes', 'two')])
    await desk.turn(id, 'Yes', 'three')
    const rows = await operations()
    expect(rows).toHaveLength(1)
    expect(rows[0]).toMatchObject({ revision: 1, status: 'succeeded' })
    expect(tms.write).toHaveBeenCalledExactlyOnceWith(ndr.awb, JSON.parse(rows[0].action), rows[0].id)
  })

  it('never transfers an older affirmative to a correction that wins the transaction', async () => {
    const tms = fake()
    const { store, desk, id, operations } = await prepare(() => tms)
    const save = store.save.bind(store)
    const ready = signal(), resume = signal()
    store.save = async (c, change) => {
      if (change && 'create' in change && change.create.type === 'reattempt' && change.create.payload.slot === 'morning') {
        ready.release()
        await resume.promise
      }
      return save(c, change)
    }
    const oldConsent = desk.turn(id, 'Yes, correct')
    await ready.promise
    await desk.turn(id, 'Actually, evening instead')
    resume.release()
    await oldConsent
    expect(tms.write).not.toHaveBeenCalled()
    expect(await operations()).toHaveLength(0)
    expect((await store.get(id)).data.state.pending?.payload).toMatchObject({ slot: 'evening' })
    await desk.turn(id, 'Yes, correct')
    expect(tms.write).toHaveBeenCalledTimes(1)
    expect(tms.write.mock.calls[0][1].payload).toMatchObject({ slot: 'evening' })
  })

  it('reconciles a timeout after one successful external mutation without another courier run', async () => {
    const tms = fake()
    const mutations: Parameters<Tms['write']>[] = []
    tms.write.mockImplementation(async (...request) => {
      mutations.push(request)
      throw new DOMException('Response lost', 'TimeoutError')
    })
    tms.applied.mockImplementation(async (...request) => {
      expect(request).toEqual(mutations[0])
      return true
    })
    const { desk, id, operations } = await prepare(() => tms)
    await desk.turn(id, 'Yes')
    expect(mutations).toHaveLength(1)
    expect(tms.applied).toHaveBeenCalledTimes(1)
    expect((await operations())[0].status).toBe('succeeded')
  })

  it('checks authoritative state when replay returns 409 after a lost POST response', async () => {
    const { db } = open()
    const attempts: [string | null, string][] = []
    const fetcher: typeof fetch = async (_url, init) => {
      if (init?.method === 'POST') {
        attempts.push([new Headers(init.headers).get('idempotency-key'), String(init.body)])
        if (attempts.length === 1) throw new DOMException('Response lost', 'TimeoutError')
        return Response.json({error:{code:'CONFLICT'}}, {status:409})
      }
      return Response.json({
        awb: ndr.awb, status: 'REATTEMPT_SCHEDULED', payment_mode: 'COD', opted_out: false,
        next_attempt: { date: '2026-12-28', slot: 'morning' }, address: ndr.address,
        timeline: [{event:'REATTEMPT_SCHEDULED'}]
      })
    }
    const { desk, id, operations } = await prepare((key, onRetry, beforeWrite) =>
      new TmsClient(key, { db, fetcher, onRetry, beforeWrite, wait: async () => {} }), db)
    await desk.turn(id, 'Yes')
    const [row] = await operations()
    expect(attempts).toEqual(Array(2).fill([row.id, JSON.stringify(JSON.parse(row.action).payload)]))
    expect(row.status).toBe('succeeded')
  })

  it('holds an unverified outcome for an operator instead of reporting success', async () => {
    const tms = fake()
    tms.write.mockRejectedValue(new Error('Service unavailable'))
    tms.applied.mockRejectedValue(new Error('Cannot verify'))
    const { desk, store, id, operations } = await prepare(() => tms)
    const replies = await desk.turn(id, 'Yes')
    expect(replies.join(' ')).not.toMatch(/confirmed|scheduled/i)
    expect((await operations())[0].status).toBe('uncertain')
    const c = await store.get(id)
    expect(c.data).toMatchObject({ attention: true, actions: [], state: {phase:'ESCALATED'} })
    await expect(desk.control(c, 'agent')).rejects.toThrow(/verify/i)
    await desk.turn(id, 'Yes')
    tms.applied.mockResolvedValueOnce(false).mockResolvedValueOnce(true)
    await expect(desk.verify(c)).rejects.toThrow(/matching change/i)
    await desk.verify(c)
    expect((await operations())[0].status).toBe('succeeded')
    expect((await store.get(id)).data).toMatchObject({attention:false,actions:['reattempt'],state:{phase:'RESOLVED'}})
    expect(tms.write).toHaveBeenCalledTimes(1)
  })

  it.each(['pending', 'in_flight'])('recovers a %s operation after reopening the SQLite file', async status => {
    const directory = mkdtempSync(join(tmpdir(), 'relay-ledger-'))
    cleanup.push(() => rmSync(directory, {recursive:true, force:true}))
    const path = join(directory, 'recovery.sqlite')
    const first = open(path)
    const tms = fake()
    const { desk, store, id, operations } = await prepare(() => tms, first.db)
    if (status === 'pending') {
      desk.dispatch = async () => { throw new Error('Simulated crash') }
    } else {
      const save = store.save.bind(store)
      store.save = async (c, change) => {
        if (change && 'finish' in change) throw new Error('Simulated crash')
        return save(c, change)
      }
    }
    await expect(desk.turn(id, 'Yes')).rejects.toThrow('Simulated crash')
    const [row] = await operations()
    expect(row.status).toBe(status)
    first.close()

    const second = open(path)
    let now = start + 1_000
    tms.applied.mockResolvedValue(status === 'in_flight')
    const restarted = new Desk(new Store(second.db, secret), () => tms, () => now)
    await restarted.recover()
    expect((await second.db.first<Operation>('SELECT * FROM operations'))?.status).toBe(status)
    now += 181_000
    await restarted.recover()
    await restarted.recover()
    expect(tms.write).toHaveBeenCalledExactlyOnceWith(ndr.awb, JSON.parse(row.action), row.id)
    if (status === 'in_flight') {
      expect(tms.applied).toHaveBeenCalledExactlyOnceWith(ndr.awb, JSON.parse(row.action), row.id)
    }
    expect(await second.db.all('SELECT id,status FROM operations')).toEqual([{id:row.id,status:'succeeded'}])
    expect((await restarted.store.get(id)).data.state.phase).toBe('RESOLVED')
  })

  it('rechecks STOP before issuing a queued payment link when quota reopens', async () => {
    const { db } = open()
    const budget = new RateLimiter(tenantKey, db)
    let now = start
    for (let i = 0; i < 30; i++) expect(await budget.reserve(now)).toBe(0)
    const firstWait = signal(), bothWaiting = signal(), renew = signal()
    let waiting = 0
    const wait = async () => {
      waiting++
      if (waiting === 1) firstWait.release()
      if (waiting === 2) bothWaiting.release()
      await renew.promise
    }
    const posts: string[] = []
    const fetcher: typeof fetch = async (url, init) => {
      if (init?.method === 'POST') posts.push(String(url).split('/').at(-1)!)
      return Response.json({
        awb: ndr.awb, status: 'NDR', payment_mode: 'COD', opted_out: true,
        next_attempt: null, address: ndr.address, timeline: [{ event: 'CUSTOMER_OPTED_OUT' }]
      })
    }
    const { desk, store, id } = await prepare((key, onRetry, beforeWrite) =>
      new TmsClient(key, {db, fetcher, wait, now:() => now, onRetry, beforeWrite}), db, () => now)
    await desk.turn(id, 'I want to pay online')
    const payment = desk.turn(id, 'Yes')
    await firstWait.promise
    const stop = desk.turn(id, 'STOP')
    await bothWaiting.promise
    expect((await store.get(id)).data.state.phase).toBe('OPTED_OUT')
    expect(posts).toEqual([])
    now += 61_000
    renew.release()
    const [paymentReply, stopReply] = await Promise.all([payment, stop])
    expect(posts).toEqual(['opt-out'])
    expect(paymentReply).toEqual([])
    expect(stopReply).toHaveLength(1)
  })
})
