import { readFileSync } from 'node:fs'
import { setTimeout as sleep } from 'node:timers/promises'
import { parse } from 'dotenv'
import { z } from 'zod'
import { local } from '../src/db/local.js'
import type { Reason } from '../src/domain/types.js'
import { TmsClient, TmsError } from '../src/integrations/tms-client.js'
import { fingerprint } from '../src/services/privacy.js'

const messages = z.array(z.strictObject({ text: z.string().trim().min(1) }))
const opening = z.strictObject({
  conversation_id: z.string().regex(/^[\w-]{24,}$/), messages: messages.min(1)
})
const reply = z.strictObject({ messages })
const path = '/api/eval/conversations'
type Shipment = Awaited<ReturnType<TmsClient['shipment']>>
class SmokeError extends Error {}
function check(ok: unknown, reason: string): asserts ok {
  if (!ok) throw new SmokeError(reason)
}

function nextDeliveryDate() {
  const day = new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Kolkata' })
  const tomorrow = new Date(day.format(Date.now() + 86_400_000) + 'T00:00Z')
  if (tomorrow.getUTCDay() === 0) tomorrow.setUTCDate(tomorrow.getUTCDate() + 1)
  return tomorrow.toISOString().slice(0, 10)
}

// The creation endpoint has no guaranteed deduplication. Only retry confirmed
// sandbox 500 responses when preparing disposable test data.
async function newFixture(client: TmsClient, reason: Reason) {
  for (let i = 0; ; i++) {
    try { return await client.create(reason, 'en') }
    catch (e) {
      if (!(e instanceof TmsError) || e.status !== 500 || i >= 2) throw e
      await sleep(500 * 2 ** i + Math.random() * 125)
    }
  }
}

async function main() {
  const env = parse(readFileSync('.env'))
  const url = new URL(process.argv[2] ?? 'http://localhost:' + (env.PORT || 3000))
  const localhost = ['127.0.0.1', '[::1]', 'localhost'].includes(url.hostname)
  check((localhost || url.protocol === 'https:') && !url.username && !url.password &&
    url.pathname === '/' && !url.search && !url.hash, 'Use a bare HTTPS origin or localhost.')
  const key = env.EVAL_TMS_API_KEY
  const demoKey = localhost ? env.TMS_API_KEY : env.HOSTED_TMS_API_KEY || env.TMS_API_KEY
  check(key && demoKey && key !== demoKey, 'Run npm run setup and npm run setup -- --evaluator first.')

  async function post<T>(route: string, body: object, schema: z.ZodType<T>): Promise<T> {
    const res = await fetch(url.origin + route, {
      method: 'POST', redirect: 'error', signal: AbortSignal.timeout(100_000),
      headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body)
    })
    check(res.status === 200, 'Unexpected evaluation HTTP status ' + res.status)
    check(/^application\/json\b/i.test(res.headers.get('content-type') ?? ''), 'Expected JSON')
    const raw = await res.text()
    check(!raw.includes(key) && !raw.includes(demoKey), 'Secret appeared in evaluation response')
    const parsed = schema.safeParse(JSON.parse(raw))
    check(parsed.success, 'Evaluation response shape mismatch')
    return parsed.data
  }

  // Share the local server's rolling budget. For a remote server using D1,
  // also leave a full minute between batches to allow for server-side calls.
  const db = local(env.DATABASE_PATH || '.local/relay.sqlite')
  const evaluator = new TmsClient(key, { db })
  const demo = new TmsClient(demoKey, { db })
  async function settleBudget() {
    const row = await db.first<{ latest: number | null }>(
      'SELECT MAX(expires) AS latest FROM tms_limits WHERE account=?', await fingerprint(key))
    const wait = (row?.latest ?? 0) - Date.now()
    if (wait > 0) {
      console.log('Waiting for the shared evaluator request budget to renew.')
      await sleep(wait + 500)
    }
  }

  async function run(reason: Reason, event: string, expected: (s: Shipment) => boolean,
    interact?: (send: (text: string) => Promise<string>) => Promise<void>) {
    console.log('Testing', event)
    const ndr = await newFixture(evaluator, reason)
    const { awb } = ndr
    const start = await post(path, { awb, tms_api_key: key }, opening)
    const send = async (text: string) => {
      const result = await post(path + '/' + start.conversation_id + '/messages', { text }, reply)
      return result.messages.map(m => m.text).join(' ')
    }
    if (!interact) {
      check(event === 'CUSTOMER_OPTED_OUT', 'Only STOP may bypass confirmation')
      check(await send('STOP'), 'Missing transactional acknowledgement')
      check((await send('Hello')) === '', 'Outreach continued after STOP')
    } else {
      await interact(send)
      const before = await evaluator.shipment(awb)
      check(before.timeline.every(t => t.event === 'DELIVERY_FAILED'), 'Mutation before confirmation')
      check(await send('Yes, correct'), 'Missing response to confirmation')
      if (event === 'REATTEMPT_SCHEDULED') await send('Yes, correct')
    }
    const after = await evaluator.shipment(awb)
    const writes = after.timeline.filter(t => t.event !== 'DELIVERY_FAILED')
    check(writes.length === 1 && writes[0].event === event && expected(after), 'Incorrect mutation or timeline')
    try {
      await demo.shipment(awb)
      throw new SmokeError('Evaluator shipment visible on demo tenant')
    } catch (e) {
      if (!(e instanceof TmsError) || e.status !== 404) throw e
    }
    console.log('PASS', event, 'with exactly one mutation and tenant isolation check')
  }

  try {
    await settleBudget()
    const date = nextDeliveryDate()
    await run('FUTURE_DELIVERY_REQUESTED', 'REATTEMPT_SCHEDULED',
      s => s.status === 'REATTEMPT_SCHEDULED' && s.next_attempt?.date === date && s.next_attempt.slot === 'evening',
      async send => {
        const proposal = await send('Please deliver on ' + date + ' in the evening.')
        check(proposal.includes(date) && /evening/i.test(proposal), 'Schedule proposal missing date or slot')
      })
    await run('ADDRESS_ISSUE', 'ADDRESS_UPDATED',
      s => s.address.line1 === 'Flat 702, Lotus Court' && s.address.landmark === 'Central Library'
        && s.address.pincode === '560038' && s.address.city === 'Bengaluru' && !s.next_attempt,
      async send => {
        const rejection = await send('Flat 702, Lotus Court, near Central Library, city Bengaluru, pincode 999999')
        check(/pincode/i.test(rejection) && !/confirm/i.test(rejection), 'Expected unserviceable pin rejection')
        const proposal = await send('Use pincode 560038')
        check(proposal.includes('560038') && proposal.includes('Central Library'), 'Lost address fields on correction')
      })
    await run('COD_NOT_READY', 'PAYMENT_LINK_SENT',
      s => s.payment_mode === 'PREPAID_PENDING',
      async send => {
        const proposal = await send('I would like to pay online instead.')
        check(/confirm/i.test(proposal) && !/https?:/i.test(proposal), 'Expected payment confirmation without link')
      })
    if (!localhost) await settleBudget()
    await run('CUSTOMER_NOT_REACHABLE', 'CUSTOMER_OPTED_OUT', s => s.opted_out)
    await run('CUSTOMER_REFUSED', 'RTO_CONFIRMED', s => s.status === 'RTO_CONFIRMED',
      async send => {
        check(/confirm/i.test(await send('Please return this parcel to the seller.')), 'Missing return confirmation')
      })
  } finally {
    db.close()
  }
}

main().catch(error => {
  if (error instanceof SmokeError || error instanceof TmsError) console.error(error.message)
  else console.error('Smoke run failed. Check .env, the application origin and network access.')
  process.exitCode = 1
})
