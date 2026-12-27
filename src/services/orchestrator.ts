import { type Conversation, event, message, type Operation, type Outcome, Store } from '../db/store.js'
import {
  defaults,
  type Action,
  type BrandConfig,
  type Context,
  type Ndr,
  type Tms,
} from '../domain/types.js'
import { say } from '../domain/responses.js'
import { opening, respond, reminder, result, isOptOut, validDate } from '../domain/conversation-engine.js'
import { disallowedPromise, normalize } from '../domain/language.js'
import { TmsError } from '../integrations/tms-client.js'
import { fingerprint, opaque } from './privacy.js'

export type ClientFactory = (
  key: string,
  retry?: (reason: string) => Promise<void>,
  beforeWrite?: () => Promise<boolean>,
) => Tms
export class Conflict extends Error {}
const lease = 180_000

function equivalent(a: Action, b: Action) {
  if (a.type !== b.type) return false
  if (a.type === 'reattempt' && b.type === 'reattempt') {
    return a.payload.date === b.payload.date && a.payload.slot === b.payload.slot
  }
  if (a.type === 'address_update' && b.type === 'address_update') {
    const clean = (s: string) => s.normalize('NFC').toLowerCase().replace(/\s+/g, ' ').trim()
    return (['line1', 'landmark', 'city', 'pincode'] as const).every(
      (k) => clean(a.payload[k]) === clean(b.payload[k]),
    )
  }
  return true
}

export class Desk {
  constructor(
    readonly store: Store,
    readonly client: ClientFactory,
    readonly now = Date.now,
  ) {}

  context(ndr: Ndr, config: BrandConfig, tenant: string): Context {
    return {
      ndr,
      now: new Date(this.now()),
      config,
      serviceable: async (pin) => this.client(await this.store.key(tenant)).serviceable(pin),
    }
  }

  async ingest(tenant: string, items: Ndr[]) {
    if (!items.length) return 0
    if (items.length > 50) {
      let inserted = 0
      for (let i = 0; i < items.length; i += 50)
        inserted += await this.ingest(tenant, items.slice(i, i + 50))
      return inserted
    }
    const ids = items.map((x) => x.ndr_id)
    const seen = await this.store.db.all<{ ndr: string }>(
      'SELECT ndr FROM conversations WHERE tenant=? AND ndr IN (' + ids.map(() => '?').join(',') + ')',
      tenant,
      ...ids,
    )
    const existing = new Set(seen.map((x) => x.ndr))
    items = items.filter((x) => !existing.has(x.ndr_id))
    if (!items.length) return 0
    const settings = await this.store.db.all<{ brand: string; config: string }>(
      'SELECT brand,config FROM settings WHERE tenant=?',
      tenant,
    )
    const configs = new Map<string, BrandConfig>(settings.map((s) => [s.brand, JSON.parse(s.config)]))
    const inserts = await Promise.all(
      items.map(async (ndr) => {
        const config = configs.get(ndr.brand) ?? defaults
        const ctx = this.context(ndr, config, tenant)
        return this.store.prepare(tenant, ndr, opening(ctx), this.now(), config)
      }),
    )
    return (await this.store.db.batch(inserts)).reduce((a, b) => a + b, 0)
  }

  async turn(id: string, text: string, requestId?: string): Promise<string[]> {
    for (let attempt = 0; attempt < 6; attempt++) {
      const c = await this.store.get(id)
      const d = c.data
      if (
        d.state.phase === 'OPTED_OUT' ||
        (requestId && d.requests.includes(requestId)) ||
        (await this.store.suppressed(c))
      )
        return []
      c.updated = this.now()
      c.due = null
      if (requestId) d.requests.push(requestId)
      d.replied = true
      message(c, 'customer', text)
      event(c, 'Customer replied')
      const stop = isOptOut(text)
      if (
        !stop &&
        (d.owner === 'human' ||
          ['ESCALATED', 'CLOSED', 'RTO_CONFIRMED', 'WRITE_PENDING'].includes(d.state.phase))
      ) {
        if (d.owner === 'human') d.attention = true
        if (await this.store.save(c)) return []
        continue
      }
      const ctx = this.context(d.ndr, await this.store.config(c.tenant, d.ndr.brand), c.tenant)
      const decision = await respond(d.state, text, ctx)
      const proposed = decision.execute ?? decision.state.pending
      if (proposed && proposed.type !== 'opt_out' && d.actions.includes(proposed.type)) {
        const prior = await this.store.db.first<{ action: string }>(
          `SELECT action FROM operations WHERE conversation=? AND status='succeeded'
           AND json_extract(action,'$.type')=? ORDER BY revision DESC LIMIT 1`,
          id,
          proposed.type,
        )
        if (prior && equivalent(JSON.parse(prior.action), proposed)) {
          d.state = { ...decision.state, phase: 'RESOLVED', pending: undefined }
          const reply = say(d.state.language, 'done')
          message(c, 'agent', reply)
          event(c, 'Existing TMS change matched · no new write')
          if (await this.store.save(c)) return [reply]
          continue
        }
      }
      const action = decision.execute
      // A competing turn won the previous compare-and-swap. Consent belongs
      // to the proposal the customer saw, never to a newly installed one.
      if (attempt > 0 && action && action.type !== 'opt_out') return []
      if (d.state.language !== decision.state.language)
        event(c, 'Language changed to ' + decision.state.language)
      d.state = decision.state
      d.lastIntent = decision.intent
      for (const item of decision.events ?? []) event(c, item)
      message(c, 'agent', decision.reply)
      const replies = decision.reply ? [decision.reply] : []
      if (d.state.phase === 'ESCALATED') {
        d.attention = d.escalated = true
        event(c, 'Referred to delivery desk')
      }
      if (!action) {
        if (await this.store.save(c)) return replies
        continue
      }
      d.revision++
      if (action.type === 'opt_out') {
        d.state = { phase: 'OPTED_OUT', language: d.state.language }
        d.attention = false
        event(c, 'Opt-out recorded · outreach suppressed')
      }
      const key = await fingerprint(JSON.stringify([c.tenant, d.ndr.awb, d.ndr.ndr_id, d.revision]))
      event(c, 'Write queued · ' + action.type)
      if (await this.store.save(c, { create: action, id: key })) {
        return [...replies, ...(await this.dispatch(key))]
      }
    }
    throw new Conflict('The conversation changed. Please try again.')
  }

  // A crashed process leaves a pending intent or an expired in-flight claim.
  // Re-read the original action and key; never synthesize a replacement.
  async dispatch(id: string): Promise<string[]> {
    const db = this.store.db
    const now = this.now()
    const claim = opaque()
    const won = await db.run(
      `UPDATE operations SET status='in_flight',claim=?,updated=?,attempts=attempts+1
      WHERE id=? AND (status='pending' OR (status='in_flight' AND updated<=?))`,
      claim,
      now,
      id,
      now - lease,
    )
    if (!won) return []
    const op = (await db.first<Operation>('SELECT * FROM operations WHERE id=?', id))!
    if (op.claim !== claim) return []
    const action = JSON.parse(op.action) as import('../domain/types.js').Action
    const retryLog: string[] = []
    const retry = async (reason: string) => {
      retryLog.push(reason)
      await db.run(
        'UPDATE operations SET attempts=attempts+1,updated=? WHERE id=? AND claim=?',
        this.now(),
        id,
        claim,
      )
    }
    const allowed = async () => {
      if (
        !(await db.first(
          "SELECT id FROM operations WHERE id=? AND claim=? AND status='in_flight'",
          id,
          claim,
        ))
      )
        return false
      if (action.type === 'opt_out') return true
      const current = await this.store.get(op.conversation)
      if (current.data.revision !== op.revision || (await this.store.suppressed(current))) return false
      return action.type !== 'reattempt' || validDate(action.payload.date, new Date(this.now()))
    }
    const tms = this.client(await this.store.key(op.tenant), retry, allowed)
    const confirmed = () => tms.applied(op.awb, action, id)
    let status: Outcome = 'uncertain'
    try {
      if (op.attempts > 1 && (await confirmed())) status = 'succeeded'
      else if (!(await allowed())) status = 'failed'
      else {
        await tms.write(op.awb, action, id)
        status = 'succeeded'
      }
    } catch (error) {
      if (error instanceof TmsError && !error.transient) {
        if (!retryLog.length && op.attempts === 1) status = 'failed'
        else {
          // A permanent replay error cannot disprove an earlier lost response.
          try {
            if (await confirmed()) status = 'succeeded'
          } catch {
            status = 'uncertain'
          }
        }
      } else {
        try {
          if (await confirmed()) status = 'succeeded'
          else if (await allowed()) {
            await retry('Replaying original operation')
            await tms.write(op.awb, action, id)
            status = 'succeeded'
          }
        } catch {
          // A second timeout is ambiguous. Reconciliation is read-only.
          try {
            if (await confirmed()) status = 'succeeded'
          } catch {
            status = 'uncertain'
          }
        }
      }
    }
    return this.finish(op, status, retryLog)
  }

  async verify(c: Conversation) {
    const db = this.store.db
    const op = await db.first<Operation>(
      "SELECT * FROM operations WHERE conversation=? AND status='uncertain' ORDER BY revision LIMIT 1",
      c.id,
    )
    if (!op) return
    const client = this.client(await this.store.key(c.tenant))
    if (!(await client.applied(op.awb, JSON.parse(op.action), op.id))) {
      throw new Conflict('No matching change found. Ask the courier desk before retrying.')
    }
    // Manual verification can only observe success. It cannot issue a POST.
    op.claim = opaque()
    if (await db.run("UPDATE operations SET claim=? WHERE id=? AND status='uncertain'", op.claim, op.id)) {
      await this.finish(op, 'succeeded', [])
    }
  }

  private async finish(op: Operation, status: Outcome, retries: string[]): Promise<string[]> {
    const action = JSON.parse(op.action) as import('../domain/types.js').Action
    for (let i = 0; i < 8; i++) {
      const c = await this.store.get(op.conversation)
      const d = c.data
      const ctx = this.context(d.ndr, await this.store.config(c.tenant, d.ndr.brand), c.tenant)
      c.updated = this.now()
      let reply = ''
      for (const reason of retries) event(c, 'TMS retry · ' + reason)
      event(c, 'TMS ' + status + ' · ' + action.type)
      if (status === 'succeeded') {
        if (!d.actions.includes(action.type)) d.actions.push(action.type)
        d.resolvedAt ??= c.updated
      }
      if (d.revision === op.revision) {
        if (status !== 'succeeded') d.attention = d.escalated = true
        else d.attention = false
        if (await this.store.suppressed(c)) {
          d.state = { phase: 'OPTED_OUT', language: d.state.language }
          c.due = null
        } else if (action.type !== 'opt_out') {
          const decision = result(d.state, action, status, ctx)
          d.state = decision.state
          if (d.owner === 'agent') reply = decision.reply
          message(c, 'agent', reply)
        }
      }
      if (await this.store.save(c, { finish: status, id: op.id, claim: op.claim! }))
        return reply ? [reply] : []
      if (
        !(await this.store.db.first(
          "SELECT id FROM operations WHERE id=? AND claim=? AND status IN ('in_flight','uncertain')",
          op.id,
          op.claim!,
        ))
      )
        return []
    }
    throw new Conflict('Write queued for verification')
  }

  async recover() {
    const ops = await this.store.db.all<{ id: string }>(
      `SELECT id FROM operations WHERE (status='pending' AND updated<=?)
       OR (status='in_flight' AND updated<=?) ORDER BY updated LIMIT 3`,
      this.now() - 5000,
      this.now() - lease,
    )
    for (const op of ops) await this.dispatch(op.id)
  }

  // One joined read, then one atomic batch. The version predicate cancels a
  // stale reminder if the customer or the operator intervenes during the read.
  async reminders(limit = 40, id?: string) {
    const rows = await this.store.db.all<import('../db/store.js').Stored & { config: string | null }>(
      `
      SELECT c.id,c.tenant,c.version,c.data,c.opened,c.updated,c.due,c.token,s.config
      FROM conversations c LEFT JOIN settings s ON c.tenant=s.tenant AND c.brand=s.brand
      WHERE c.due<=? AND (? IS NULL OR c.id=?) ORDER BY c.due LIMIT ?`,
      this.now(),
      id ?? null,
      id ?? null,
      limit,
    )
    const updates = []
    for (const row of rows) {
      const c: Conversation = { ...row, data: JSON.parse(row.data) }
      const d = c.data
      if (
        d.replied ||
        d.owner !== 'agent' ||
        ![
          'AWAITING_CUSTOMER',
          'COLLECTING_ADDRESS',
          'COLLECTING_PAYMENT_CHOICE',
          'COLLECTING_SCHEDULE',
        ].includes(d.state.phase)
      )
        continue
      c.updated = this.now()
      c.due = null
      if (d.reminderCount === 0) {
        const config: BrandConfig = row.config ? JSON.parse(row.config) : defaults
        message(c, 'agent', reminder(d.state, this.context(d.ndr, config, c.tenant)))
        event(c, 'One reminder posted to web chat')
        d.reminderCount = 1
        c.due = this.now() + config.escalationMinutes * 60000
      } else {
        d.attention = d.escalated = true
        d.state.phase = 'ESCALATED'
        event(c, 'No reply · referred to delivery desk')
      }
      updates.push(this.store.update(c, opaque()))
    }
    await this.store.db.batch(updates)
    return rows.length === limit
  }

  async remind(id: string) {
    await this.reminders(1, id)
  }

  async control(c: Conversation, owner: 'agent' | 'human', text?: string) {
    const d = c.data
    if (d.state.phase === 'OPTED_OUT' || (await this.store.suppressed(c)))
      throw new Conflict('This customer opted out.')
    c.updated = this.now()
    if (text) {
      if (d.owner !== 'human') throw new Conflict('Take over before replying.')
      if (
        disallowedPromise(normalize(text)) ||
        /https?:|www\.|upi:\/\/|\b(?:otp|upi\s*pin|cvv|password|card (?:details|number)|bank details)\b|ओटीपी|पिन भेज|தள்ளுபடி|பணத்தைத் திருப்பி|ஓடிபி/i.test(
          normalize(text),
        )
      )
        throw new Conflict('Avoid links, payment credentials and financial promises.')
      message(c, 'operator', text)
      event(c, 'Operator replied')
    } else {
      if (owner === 'human') {
        d.escalated = true
        c.due = null
        if (d.state.phase === 'AWAITING_CONFIRMATION') {
          delete d.state.pending
          d.state.phase = 'AWAITING_CUSTOMER'
          event(c, 'Confirmation cleared for takeover')
        }
        event(c, 'Human takeover')
      } else {
        if (d.state.phase === 'ESCALATED') {
          const pending = await this.store.db.first(
            "SELECT id FROM operations WHERE conversation=? AND status='uncertain'",
            c.id,
          )
          if (pending) throw new Conflict('Verify the uncertain TMS operation first.')
          d.state.phase = 'AWAITING_CUSTOMER'
          delete d.state.pending
        }
        event(c, 'Automation resumed')
      }
      d.owner = owner
    }
    d.attention = false
    if (!(await this.store.save(c))) throw new Conflict('A new message arrived. Please try again.')
  }
}
