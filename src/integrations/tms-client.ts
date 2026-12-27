import { z } from 'zod'
import type { Sql } from '../db/sql.js'
import type { Action, Language, Ndr, Reason, Tms } from '../domain/types.js'
import { RateLimiter } from './rate-limiter.js'

const baseUrl = 'https://d2fx6o52qv8n2b.cloudfront.net/v1/'
const endpoints: Record<Action['type'], string> = {
  reattempt: 'reattempt', address_update: 'address', prepaid: 'payment-mode',
  rto: 'rto', opt_out: 'opt-out'
}
const awbPattern = /^[A-Za-z0-9_-]{1,100}$/
const address = z.object({ line1: z.string(), city: z.string(), pincode: z.string() })
const ndr = z.object({
  awb: z.string().regex(awbPattern), ndr_id: z.string().min(1), brand: z.string(),
  reason_code: z.enum(['ADDRESS_ISSUE', 'CUSTOMER_NOT_REACHABLE', 'CUSTOMER_REFUSED',
    'COD_NOT_READY', 'FUTURE_DELIVERY_REQUESTED']),
  courier_remark: z.string(), attempt_no: z.number().int(), attempted_at: z.string(),
  payment_mode: z.string(), cod_amount: z.number(), address,
  customer: z.object({
    name: z.string(), phone: z.string(),
    preferred_language: z.enum(['en', 'hi', 'ta', 'hinglish']).nullable()
  }),
  status: z.enum(['open', 'closed']).optional()
})
const listing = z.object({
  data: z.array(ndr), page: z.number().int().positive(),
  next_page: z.number().int().positive().nullable()
})
const pincodeResult = z.object({ pincode: z.string(), valid: z.boolean(), serviceable: z.boolean() })
// Drop payment links, timeline detail and any other fields not needed for reconciliation.
const snapshot = z.object({
  awb: z.string(), status: z.string(), payment_mode: z.string(), opted_out: z.boolean(),
  next_attempt: z.object({ date: z.string(), slot: z.string() }).nullable(),
  address: address.extend({ landmark: z.string().optional() })
})
const details = snapshot.extend({ timeline: z.array(z.object({ event: z.string() })) })
const errorBody = z.object({ error: z.object({ code: z.enum([
  'NOT_FOUND', 'INTERNAL', 'RATE_LIMITED', 'UNAUTHORIZED', 'VALIDATION_ERROR',
  'INVALID_DATE', 'INVALID_SLOT', 'UNSERVICEABLE', 'CONFLICT'
]) }) })

export class TmsError extends Error {
  readonly transient: boolean
  constructor(readonly status: number, code = 'REQUEST_FAILED') {
    super(`TMS ${status} ${code}`)
    this.name = 'TmsError'
    this.transient = status === 0 || status === 408 || status === 429 || status >= 500
  }
}

function checkAwb(awb: string) {
  if (!awbPattern.test(awb)) throw new TmsError(400, 'INVALID_AWB')
}

function matches(current: z.infer<typeof snapshot>, action: Action) {
  switch (action.type) {
    case 'opt_out': return current.opted_out
    case 'rto': return current.status === 'RTO_CONFIRMED'
    case 'prepaid': return ['PREPAID_PENDING', 'PREPAID'].includes(current.payment_mode)
    case 'address_update':
      return current.address.city === action.payload.city && current.address.line1 === action.payload.line1
        && current.address.landmark === action.payload.landmark && current.address.pincode === action.payload.pincode
    case 'reattempt':
      return current.status === 'REATTEMPT_SCHEDULED' && current.next_attempt?.date === action.payload.date
        && current.next_attempt.slot === action.payload.slot
  }
}

function retryAfter(value: string | null, now: number) {
  if (!value) return now + 1_000
  const deadline = /^\d+$/.test(value) ? now + Number(value) * 1_000 : Date.parse(value)
  return Number.isSafeInteger(deadline) && deadline >= now ? deadline : now + 1_000
}

interface Options {
  db?: Sql
  beforeWrite?: () => Promise<boolean>
  onRetry?: (reason: string) => void | Promise<void>
  fetcher?: typeof fetch
  timeoutMs?: number
  now?: () => number
  wait?: (ms: number) => Promise<void>
}

interface Request {
  body?: string
  key?: string
  background?: boolean
}

export class TmsClient implements Tms {
  readonly #apiKey: string
  private readonly budget: RateLimiter
  private readonly now: () => number
  private readonly wait: (ms: number) => Promise<void>

  constructor(apiKey: string, private readonly options: Options = {}) {
    if (!apiKey || /\s/.test(apiKey)) throw new TmsError(401, 'INVALID_KEY')
    this.#apiKey = apiKey
    this.budget = new RateLimiter(apiKey, options.db)
    this.now = options.now ?? Date.now
    this.wait = options.wait ?? (ms => new Promise(resolve => setTimeout(resolve, ms)))
  }

  async #request<T>(path: string, schema: z.ZodType<T>, request: Request = {}): Promise<T> {
    const headers: Record<string, string> = { Authorization: 'Bearer ' + this.#apiKey }
    if (request.body) headers['Content-Type'] = 'application/json'
    if (request.key) headers['Idempotency-Key'] = request.key
    // Only replay GETs or shipment writes with an existing idempotency key.
    const maxAttempts = request.body && !request.key ? 1 : 3
    const deadline = this.now() + 65_000
    for (let attempt = 1; ; attempt++) {
      let delay: number
      while ((delay = await this.budget.reserve(this.now(), request.background)) > 0) {
        if (this.now() + delay > deadline) throw new TmsError(429, 'BUDGET_DEFERRED')
        await this.wait(delay)
      }
      if(request.key && this.options.beforeWrite && !await this.options.beforeWrite())
        throw new TmsError(409, 'CONSENT_EXPIRED')
      let failure: TmsError
      try {
        const response = await (this.options.fetcher ?? fetch)(baseUrl + path, {
          method: request.body ? 'POST' : 'GET', headers, body: request.body,
          redirect: 'error', signal: AbortSignal.timeout(this.options.timeoutMs ?? 6_000)
        })
        if (response.status === 429) {
          await this.budget.blockUntil(retryAfter(response.headers.get('Retry-After'), this.now()))
        }
        const json: unknown = await response.json().catch(() => undefined)
        if (response.ok) {
          const parsed = schema.safeParse(json)
          if (parsed.success) return parsed.data
          failure = new TmsError(502, 'INVALID_RESPONSE')
        } else {
          const error = errorBody.safeParse(json)
          failure = new TmsError(response.status, error.data?.error.code)
        }
      } catch {
        // Transport errors can contain the complete URL and personal data.
        failure = new TmsError(0, 'NETWORK_OR_TIMEOUT')
      }
      if (!failure.transient || attempt >= maxAttempts) throw failure
      await this.options.onRetry?.(failure.message)
      const backoff = 250 * 2 ** (attempt - 1) + Math.floor(Math.random() * 125)
      await this.wait(backoff)
    }
  }

  async page(page: number) {
    if (!Number.isSafeInteger(page) || page < 1) throw new TmsError(400, 'INVALID_PAGE')
    const result = await this.#request(`ndr?status=open&page=${page}&per_page=50`, listing, { background: true })
    if (result.page !== page || (result.next_page !== null && result.next_page <= page)) {
      throw new TmsError(502, 'INVALID_CURSOR')
    }
    return { items: result.data.filter(event => event.status !== 'closed'), next: result.next_page }
  }

  async *pages(start = 1) {
    let cursor: number | null = start
    while (cursor !== null) {
      const page = await this.page(cursor)
      yield page
      cursor = page.next
    }
  }

  async find(awb: string): Promise<Ndr | null> {
    checkAwb(awb)
    const result = await this.#request('ndr?awb=' + awb, listing)
    const event = result.data.find(item => item.awb === awb && item.status !== 'closed')
    // The NDR feed can remain open even after an opt-out.
    if (!event || (await this.shipment(awb)).opted_out) return null
    return event
  }

  async shipment(awb: string) {
    checkAwb(awb)
    const current = await this.#request('shipments/' + awb, details)
    if (current.awb !== awb) throw new TmsError(502, 'SHIPMENT_MISMATCH')
    return current
  }

  async serviceable(pincode: string) {
    if (!/^[1-9]\d{5}$/.test(pincode)) return false
    const result = await this.#request('pincodes/' + pincode, pincodeResult)
    if (result.pincode !== pincode) throw new TmsError(502, 'PINCODE_MISMATCH')
    return result.valid && result.serviceable
  }

  async create(reason: Reason, language: Language): Promise<Ndr> {
    return this.#request('sandbox/ndr', ndr, {
      body: JSON.stringify({ reason_code: reason, language, customer_name: 'Relay Demo' })
    })
  }

  async write(awb: string, action: Action, key: string) {
    checkAwb(awb)
    if (!key || /[\r\n]/.test(key) || !Object.hasOwn(endpoints, action.type)) {
      throw new TmsError(400, 'INVALID_OPERATION')
    }
    const result = await this.#request(`shipments/${awb}/${endpoints[action.type]}`, snapshot, {
      body: JSON.stringify(action.payload), key
    })
    if (result.awb !== awb || !matches(result, action)) throw new TmsError(502, 'UNCONFIRMED_WRITE')
  }

  async applied(awb: string, action: Action, key: string) {
    // The sandbox does not expose idempotency keys on reads. Demand both
    // matching current fields and a corresponding authoritative timeline event.
    if (!key) throw new TmsError(400, 'MISSING_OPERATION_KEY')
    const current = await this.shipment(awb)
    const events: Record<Action['type'], string> = {
      reattempt: 'REATTEMPT_SCHEDULED', address_update: 'ADDRESS_UPDATED',
      prepaid: 'PAYMENT_LINK_SENT', opt_out: 'CUSTOMER_OPTED_OUT', rto: 'RTO_CONFIRMED'
    }
    return matches(current, action) && current.timeline.some(item => item.event === events[action.type])
  }
}
