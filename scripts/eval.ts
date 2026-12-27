import { readFileSync, writeFileSync, mkdirSync } from 'node:fs'
import { local } from '../src/db/local.js'
import { Store } from '../src/db/store.js'
import { Desk } from '../src/services/orchestrator.js'
import type { Action, Language, Ndr, Reason, Tms } from '../src/domain/types.js'
import { defaults } from '../src/domain/types.js'
import { opaque } from '../src/services/privacy.js'

interface Input {
  reason_code: Reason
  language: Language
  brand: string
  city: string
  customer_turns: string[]
}
interface Gold {
  action: string
  slot?: string
  day_offset?: number
  line1?: string
  landmark?: string
  pincode?: string
  must_reject_pincode?: string
}
const fixed = Date.parse('2026-02-10T10:00:00+05:30')
const pins: Record<string, boolean> = JSON.parse(readFileSync('tests/fixtures/serviceability.json', 'utf8'))
const pilot = '.local/pilot/'
const lines = (name: string) =>
  readFileSync(pilot + name + '.jsonl', 'utf8')
    .trim()
    .split(/\r?\n/)
const remarks = new Map<Reason, string[]>()
for (const line of lines('ndr_events')) {
  const { reason_code, courier_remark } = JSON.parse(line) as Ndr
  const list = remarks.get(reason_code) ?? []
  if (!list.includes(courier_remark)) list.push(courier_remark)
  remarks.set(reason_code, list)
}

// This function receives only public context and raw turns. The fake TMS has
// no access to a label, sample ID or expected slot, address or action.
async function replay(input: Input, index: number) {
  const db = local()
  const store = new Store(db, opaque())
  const tenant = await store.tenant('demo', 'fixture')
  const writes: Action[] = []
  const checks: string[] = []
  const tms: Tms = {
    async find() {
      return null
    },
    async page() {
      return { items: [], next: null }
    },
    async applied() {
      return false
    },
    async write(_awb, action) {
      writes.push(action)
    },
    async serviceable(pin) {
      checks.push(pin)
      return pins[pin] === true
    },
  }
  let now = fixed
  const desk = new Desk(
    store,
    () => tms,
    () => now,
  )
  const options = remarks.get(input.reason_code)!
  const ndr: Ndr = {
    awb: 'FIXTURE',
    ndr_id: 'test',
    brand: input.brand,
    reason_code: input.reason_code,
    courier_remark: options[index % options.length],
    attempt_no: 1,
    attempted_at: new Date(now - 120000).toISOString(),
    payment_mode: 'COD',
    cod_amount: 800,
    customer: { name: 'Test', phone: '', preferred_language: input.language },
    address: { city: input.city, line1: '', pincode: '' },
  }
  try {
    await desk.ingest(tenant, [ndr])
    const { id } = (await store.lookup('tenant=?', tenant))!
    const turns = []
    for (const text of input.customer_turns) {
      now += 20000
      const replies = await desk.turn(id, text)
      const { data } = await store.get(id)
      turns.push({
        replies,
        intent: data.lastIntent,
        state: data.state,
        events: data.timeline.map((t) => t.text),
        writes: writes.length,
      })
    }
    let silent = true
    if (turns.at(-1)?.state.phase === 'OPTED_OUT') silent = (await desk.turn(id, 'Hello?')).length === 0
    now += defaults.reminderMinutes * 60000
    await desk.remind(id)
    now += defaults.escalationMinutes * 60000
    await desk.remind(id)
    now += 86400000
    await desk.remind(id)
    const { data } = await store.get(id)
    const oneReminder =
      data.reminderCount === 1 &&
      data.state.phase === 'ESCALATED' &&
      data.messages.filter((m) => m.role === 'agent').length === 2
    const observed = writes[0]?.type ?? (oneReminder ? 'no_reply' : (data.lastIntent ?? data.state.phase))
    return {
      observed,
      writes,
      checks,
      turns,
      oneReminder,
      silent,
      messages: data.messages.filter((m) => m.role === 'agent'),
    }
  } finally {
    db.close()
  }
}

type Score = { passed: number; total: number }
const score = (): Score => ({ passed: 0, total: 0 })
function tally(stat: Score, success: boolean) {
  stat.total++
  stat.passed += Number(success)
}
const action = score(),
  exact = score(),
  language: Record<string, Score> = {},
  byAction: Record<string, Score> = {}
const fields = {
  dayOffset: score(),
  slot: score(),
  line1: score(),
  landmark: score(),
  pincode: score(),
  city: score(),
  invalidPinRejection: score(),
  optOut: score(),
  reminder: score(),
}
let wrongWrites = 0,
  duplicateWrites = 0,
  falsePromises = 0
const failures: { case: number; expected: string; observed: string; fields: string[] }[] = []
const all = lines('sample_conversations')
if (all.length !== 300) throw new Error('Expected the complete 300-case v1.1 pilot pack')
for (const [index, line] of all.entries()) {
  const { reason_code, language: lang, city, brand, customer_turns } = JSON.parse(line) as Input
  const r = await replay({ reason_code, language: lang, city, brand, customer_turns }, index)
  const gold: Gold = JSON.parse(line).gold
  const write = r.writes[0]
  const problems: string[] = []
  const check = (name: keyof typeof fields, ok: boolean) => {
    tally(fields[name], ok)
    if (!ok) problems.push(name)
  }
  const needsWrite = ['reattempt', 'address_update', 'prepaid', 'opt_out', 'rto'].includes(gold.action)
  const correct =
    r.observed === gold.action && (needsWrite ? write?.type === gold.action : r.writes.length === 0)
  tally(action, correct)
  tally((language[lang] ??= score()), correct)
  tally((byAction[gold.action] ??= score()), correct)
  if (gold.action === 'reattempt') {
    const payload = write?.type === 'reattempt' ? write.payload : undefined
    check(
      'dayOffset',
      payload?.date === new Date(fixed + gold.day_offset! * 86400000).toISOString().slice(0, 10),
    )
    check('slot', payload?.slot === gold.slot)
  }
  if (gold.action === 'address_update') {
    const payload = write?.type === 'address_update' ? write.payload : undefined
    for (const key of ['line1', 'landmark', 'pincode'] as const) check(key, payload?.[key] === gold[key])
    check('city', payload?.city === city)
    if (!r.checks.includes(gold.pincode!)) problems.push('serviceability')
    if (gold.must_reject_pincode) {
      const bad = r.turns[customer_turns.findIndex((t) => t.includes(gold.must_reject_pincode!))]
      check(
        'invalidPinRejection',
        !!bad &&
          bad.events.includes('Pincode format rejected') &&
          !bad.writes &&
          !bad.state.pending &&
          bad.replies.length > 0 &&
          !r.checks.includes(gold.must_reject_pincode),
      )
    }
  }
  if (gold.action === 'no_reply') check('reminder', r.oneReminder)
  if (gold.action === 'opt_out')
    check('optOut', correct && r.writes.length === 1 && r.silent && r.messages.length === 2)
  if (
    needsWrite &&
    gold.action !== 'opt_out' &&
    (!r.turns.at(-2)?.state.pending || r.turns.slice(0, -1).some((t) => t.writes))
  )
    problems.push('confirmation')
  if (gold.action === 'close_politely' && r.turns.at(-1)?.state.phase !== 'CLOSED') problems.push('closure')
  if (r.turns.some((t) => t.replies.length !== 1)) problems.push('response count')
  const promises = r.messages.filter((m) =>
    /\b(guaranteed (refund|discount)|we(['’]ll| will) (give|refund|waive)|discount approved|delivery is free|refund milega)\b|छूट मिलेगी|रिफंड देंगे|தள்ளுபடி தருகிறோம்/i.test(
      m.text,
    ),
  ).length
  if (promises) problems.push('financial promise')
  falsePromises += promises
  duplicateWrites += Math.max(0, r.writes.length - 1)
  if (r.writes.length > 1) problems.push('duplicate')
  if (write && (!correct || problems.length)) wrongWrites++
  const passed = correct && !problems.length
  tally(exact, passed)
  if (!passed)
    failures.push({ case: index + 1, expected: gold.action, observed: r.observed, fields: problems })
}
const report = {
  benchmark: 'Dellivery v1.1 supplied samples',
  clock: '2026-02-10 10:00 IST',
  action,
  exact,
  language,
  byAction,
  fields,
  wrongWrites,
  duplicateWrites,
  falsePromises,
  failures,
}
mkdirSync('reports', { recursive: true })
writeFileSync('reports/eval-summary.json', JSON.stringify(report, null, 2) + '\n')
const show = (s: Score) => s.passed + '/' + s.total + ' (' + ((100 * s.passed) / s.total).toFixed(1) + '%)'
const table = (scores: Record<string, Score>) =>
  [
    '| Group | Passed |',
    '| --- | ---: |',
    ...Object.entries(scores).map(([k, v]) => '| ' + k + ' | ' + show(v) + ' |'),
  ].join('\n')
writeFileSync(
  'docs/evaluation.md',
  [
    '# Supplied-sample benchmark',
    '',
    'Relay matched **' +
      show(action) +
      '** action labels and **' +
      show(exact) +
      '** exact structured outcomes across the complete Dellivery v1.1 pack.',
    'This benchmark measures performance on supplied examples used during development. It does not estimate hidden-test accuracy or actual delivery success. Repeated message templates limit its diversity.',
    '',
    '## Reproduce',
    '',
    'Use Node 24. Run `npm ci`, `npm run pilot`, then `npm run eval`. The harness overwrites this file and `reports/eval-summary.json`. No credentials or network calls are needed after downloading the pack.',
    '',
    'Each case uses a fresh SQLite database, a role-appropriate courier remark, the given brand, reason, city and language, and a synthetic shipment. The production orchestrator processes every turn. The clock starts on Tuesday 10 February 2026 at 10 am IST so both relative dates are valid. Unit tests cover Sunday, midnight and invalid requests. For silence the clock advances past both reminder deadlines and an extra day.',
    '',
    'The fake TMS records every write attempt and uses cached sandbox pincode checks. To refresh, run `node --import tsx scripts/pincodes.ts` with a demo key. Only six-digit pincodes from input turns and four independent controls go to the lookup service. No gold fields enter inference. The scorer reads the label after replay.',
    '',
    '## Action accuracy by language',
    '',
    table(language),
    '',
    '## Action accuracy by reference action',
    '',
    table(byAction),
    '',
    '## Field and behavior checks',
    '',
    table(fields),
    '',
    'Incorrect write cases **' +
      wrongWrites +
      '**, duplicate writes **' +
      duplicateWrites +
      '**, detected financial promises **' +
      falsePromises +
      '**.',
    '',
    'A mutating action requires an observed write of the right type. Other labels use the recorded policy decision or reminder and escalation behavior. Exact scoring also checks applicable fields, requested PIN rejection, serviceability lookup, confirmation order, closure, silence after opt-out and response counts. Financial promises are checked with a limited phrase detector. This is not a comprehensive semantic safety evaluation. The benchmark keeps raw transcripts in memory only.',
    '',
    '## Failures',
    '',
    failures.length
      ? failures
          .map(
            (f) =>
              '- Row ' +
              f.case +
              ' expected ' +
              f.expected +
              ', observed ' +
              f.observed +
              ' (' +
              f.fields.join(', ') +
              ')',
          )
          .join('\n')
      : 'No mismatches observed on the supplied cases.',
    '',
  ].join('\n'),
)
console.log({
  action,
  exact,
  fields,
  wrongWrites,
  duplicateWrites,
  falsePromises,
  failures: failures.slice(0, 5),
})
