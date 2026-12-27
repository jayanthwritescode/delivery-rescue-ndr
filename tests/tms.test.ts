import { describe, expect, it, vi } from 'vitest'
import { local } from '../src/db/local.js'
import type { Action, Ndr } from '../src/domain/types.js'
import { RateLimiter } from '../src/integrations/rate-limiter.js'
import { TmsClient } from '../src/integrations/tms-client.js'

const event: Ndr = {
  awb: 'DEMO-1', ndr_id: 'N1', reason_code: 'CUSTOMER_NOT_REACHABLE',
  brand: 'Fixture', courier_remark: 'Unavailable', attempt_no: 1,
  attempted_at: '2026-02-10T08:00:00Z', cod_amount: 425, payment_mode: 'COD',
  customer: { name: 'Example', phone: '', preferred_language: null },
  address: { line1: 'Test lane', city: 'Bengaluru', pincode: '560038' }
}
const action: Action = {
  type: 'reattempt', payload: { date: '2026-02-11', slot: 'afternoon', note: 'Confirmed' }
}
const scheduled = {
  awb: event.awb, status: 'REATTEMPT_SCHEDULED', payment_mode: 'COD', opted_out: false,
  next_attempt: { date: action.payload.date, slot: action.payload.slot }, address: event.address,
  timeline: [{ event: 'REATTEMPT_SCHEDULED' }]
}
const pin = { pincode: '560038', valid: true, serviceable: true }

function mock(fetcher: typeof fetch) {
  let now = Date.parse('2026-02-10T08:00:00Z')
  const retries: string[] = []
  const client = new TmsClient(crypto.randomUUID(), {
    fetcher, now: () => now, wait: async ms => { now += ms },
    onRetry: reason => { retries.push(reason) }
  })
  return { client, retries, time: () => now }
}

describe('TMS listings and serviceability', () => {
  it('follows next_page, including nonconsecutive cursors, through null', async () => {
    const pages: number[] = []
    const { client } = mock(async url => {
      const { pathname, searchParams } = new URL(String(url))
      expect(pathname).toBe('/v1/ndr')
      expect(searchParams.get('status')).toBe('open')
      expect(searchParams.get('per_page')).toBe('50')
      const page = Number(searchParams.get('page'))
      pages.push(page)
      return Response.json({
        data: [{ ...event, ndr_id: 'N' + page }], page, next_page: page === 1 ? 3 : null
      })
    })
    const seen: string[] = []
    for await (const { items } of client.pages()) seen.push(...items.map(n => n.ndr_id))
    expect(pages).toEqual([1, 3])
    expect(seen).toEqual(['N1', 'N3'])
  })

  it('rejects a non-advancing cursor instead of polling forever', async () => {
    const { client } = mock(async () => Response.json({ page: 2, next_page: 2, data: [] }))
    await expect(client.page(2)).rejects.toThrow('INVALID_CURSOR')
  })

  it('looks up the given AWB only and suppresses previously opted out customers', async () => {
    const calls: string[] = []
    const { client } = mock(async url => {
      const { pathname, search } = new URL(String(url))
      calls.push(pathname + search)
      return Response.json(pathname.endsWith('ndr')
        ? { data: [{...event, status: 'open'}], page: 1, next_page: null }
        : { ...scheduled, opted_out: true })
    })
    await expect(client.find(event.awb)).resolves.toBeNull()
    expect(calls).toEqual(['/v1/ndr?awb=DEMO-1','/v1/shipments/DEMO-1'])
  })

  it('rejects unexpected paths and malformed pins without transmitting them', async () => {
    const fetcher = vi.fn<typeof fetch>()
    const { client } = mock(fetcher)
    await expect(client.find('../other?name=foo')).rejects.toThrow('INVALID_AWB')
    expect(await client.serviceable('56000')).toBe(false)
    expect(await client.serviceable('123456/other')).toBe(false)
    expect(fetcher).not.toHaveBeenCalled()
  })

  it('checks serviceability independently of valid syntax and rejects mismatched replies', async () => {
    const fetcher = vi.fn<typeof fetch>()
      .mockResolvedValueOnce(Response.json({ ...pin, serviceable: false }))
      .mockResolvedValueOnce(Response.json({ ...pin, pincode: '400001' }))
    const { client } = mock(fetcher)
    await expect(client.serviceable('560038')).resolves.toBe(false)
    await expect(client.serviceable('560038')).rejects.toThrow('PINCODE_MISMATCH')
  })
})

describe('TMS resilience', () => {
  it.each(['5', 'Tue, 10 Feb 2026 08:00:05 GMT'])('honours Retry-After %s', async retryAfter => {
    const fetcher = vi.fn<typeof fetch>()
      .mockResolvedValueOnce(Response.json({}, {status: 429, headers: { 'Retry-After': retryAfter }}))
      .mockResolvedValueOnce(Response.json(pin))
    const { client, time, retries } = mock(fetcher)
    const before = time()
    expect(await client.serviceable('560038')).toBe(true)
    expect(time() - before).toBe(5_000)
    expect(retries).toHaveLength(1)
  })

  it('backs off after 500 and accepts a valid response on retry', async () => {
    const fetcher = vi.fn<typeof fetch>()
      .mockResolvedValueOnce(Response.json({ error: { code: 'INTERNAL', message: 'Sensitive' } }, { status: 500 }))
      .mockResolvedValueOnce(Response.json(pin))
    const { client, time, retries } = mock(fetcher)
    const before = time()
    expect(await client.serviceable('560038')).toBe(true)
    expect(time() - before).toBeGreaterThanOrEqual(250)
    expect(retries).toEqual(['TMS 500 INTERNAL'])
  })

  it.each([400, 401, 403, 422])('never retries permanent %d and strips untrusted diagnostics', async status => {
    const fetcher = vi.fn<typeof fetch>().mockResolvedValueOnce(Response.json({
      error: { code: 'private', message: 'private' }
    }, { status }))
    const { client } = mock(fetcher)
    await expect(client.serviceable('560038')).rejects.toMatchObject({
      status, transient: false, message: 'TMS ' + status + ' REQUEST_FAILED'
    })
    expect(fetcher).toHaveBeenCalledTimes(1)
  })

  it('limits transient failures to three attempts with no raw network error in diagnostics', async () => {
    const fetcher = vi.fn<typeof fetch>().mockRejectedValue(new Error('sensitive detail'))
    const { client, retries } = mock(fetcher)
    await expect(client.serviceable('560038')).rejects.toMatchObject({ status: 0, transient: true })
    expect(fetcher).toHaveBeenCalledTimes(3)
    expect(retries).toEqual(['TMS 0 NETWORK_OR_TIMEOUT', 'TMS 0 NETWORK_OR_TIMEOUT'])
  })

  it('replays the same key and body when a successful mutation loses the HTTP response', async () => {
    const applied = new Map<string, string>()
    const attempts: [string, string][] = []
    let mutations = 0
    const { client } = mock(async (url, init) => {
      expect(new URL(String(url)).pathname).toBe('/v1/shipments/DEMO-1/reattempt')
      const key = new Headers(init?.headers).get('idempotency-key')!
      const body = String(init?.body)
      attempts.push([key, body])
      if (!applied.has(key)) {
        mutations++
        applied.set(key, body)
        throw new DOMException('Response lost', 'TimeoutError')
      }
      return Response.json(scheduled)
    })
    await client.write(event.awb, action, 'stable-key')
    expect(attempts).toEqual(Array(2).fill(['stable-key', JSON.stringify(action.payload)]))
    expect(mutations).toBe(1)
  })

  it('rejects a misleading HTTP 200 and reconciles exact postconditions with the timeline', async () => {
    const fetcher = vi.fn<typeof fetch>()
      .mockResolvedValueOnce(Response.json({...scheduled, next_attempt: null}))
      .mockResolvedValueOnce(Response.json({...scheduled, timeline: []}))
      .mockResolvedValueOnce(Response.json(scheduled))
    const { client } = mock(fetcher)
    await expect(client.write(event.awb, action, 'attempt')).rejects.toThrow('UNCONFIRMED_WRITE')
    await expect(client.applied(event.awb, action, 'attempt')).resolves.toBe(false)
    await expect(client.applied(event.awb, action, 'attempt')).resolves.toBe(true)
  })

  it('uses the correct credentials for each client and does not serialize secrets', async () => {
    const seen: string[] = []
    const fetcher: typeof fetch = async (_url, init) => {
      seen.push(new Headers(init?.headers).get('authorization')!)
      return Response.json(pin)
    }
    for (const key of ['test-account-1', 'test-account-2']) {
      const client = new TmsClient(key, { fetcher })
      await client.serviceable('560038')
      expect(JSON.stringify(client)).not.toContain(key)
    }
    expect(seen).toEqual(['Bearer test-account-1','Bearer test-account-2'])
  })
})

describe('TMS rolling rate limit', () => {
  it('serializes concurrent reservations and shares SQL cooldowns across clients', async () => {
    const db = local()
    try {
      const key = crypto.randomUUID()
      const clients = Array.from({length: 31}, () => new RateLimiter(key, db))
      const slots = await Promise.all(clients.map(client => client.reserve(1_000)))
      expect(slots.filter(wait => wait === 0)).toHaveLength(30)
      expect(slots.filter(wait => wait !== 0)).toEqual([60_000])
      await clients[0].blockUntil(80_000)
      const restarted = new RateLimiter(key, db)
      expect(await restarted.reserve(61_000)).toBe(19_000)
      expect(await new RateLimiter('another-key', db).reserve(61_000)).toBe(0)
      expect(await restarted.reserve(80_000)).toBe(0)
      const rows = await db.all('SELECT * FROM tms_limits')
      expect(JSON.stringify(rows)).not.toContain(key)
    } finally {
      db.close()
    }
  })

  it('reserves ten interactive calls, shares a key across clients and isolates other keys', async () => {
    const key = crypto.randomUUID()
    const first = new RateLimiter(key)
    const second = new RateLimiter(key)
    const other = new RateLimiter(crypto.randomUUID())
    for (let i = 0; i < 20; i++) expect(await first.reserve(1_000 + i, true)).toBe(0)
    expect(await second.reserve(2_000, true)).toBe(59_000)
    for (let i = 0; i < 10; i++) expect(await second.reserve(3_000 + i)).toBe(0)
    expect(await first.reserve(6_000)).toBe(55_000)
    expect(await other.reserve(6_000)).toBe(0)
    expect(await second.reserve(61_000)).toBe(0)
    expect(await first.reserve(61_000)).toBe(1)
  })
})
