import type { Action, BrandConfig, Decision, Ndr, State } from '../domain/types.js'
import { defaults } from '../domain/types.js'
import type { Detail, Message, Owner, Row } from '../web-api.js'
import { fingerprint, maskName, maskPhone, opaque, preview, vault } from '../services/privacy.js'
import type { Query, Sql } from './sql.js'

export type Purpose = 'demo' | 'eval'
export type Outcome = 'succeeded' | 'failed' | 'uncertain'
export interface Operation {
  id: string
  tenant: string
  conversation: string
  awb: string
  revision: number
  claim?: string
  status: Outcome | 'pending' | 'in_flight'
  action: string
  attempts: number
  updated: number
}
export interface Conversation {
  id: string
  tenant: string
  token: string
  version: string
  opened: number
  updated: number
  due: number | null
  data: {
    ndr: Ndr
    state: State
    owner: Owner
    messages: Message[]
    timeline: Detail['timeline']
    requests: string[]
    revision: number
    reminderCount: number
    replied: boolean
    escalated: boolean
    resolvedAt?: number
    actions: Action['type'][]
    attention: boolean
    lastIntent?: Decision['intent']
    contact: string
  }
}
export type Stored = Omit<Conversation, 'data'> & { data: string }
export interface Summary extends Row {
  replied: boolean
  resolution: number | null
  escalated: boolean
  actions: Action['type'][]
  outbound: number
  incoming: number
}
export const iso = (ms: number) => new Date(ms).toISOString()
export function event(c: Conversation, text: string) {
  c.data.timeline.push({ at: iso(c.updated), text })
}
export function message(c: Conversation, role: Message['role'], text: string) {
  if (text) c.data.messages.push({ role, text, at: iso(c.updated) })
}
export function summary(c: Conversation): Summary {
  const { ndr, state, messages, escalated, replied, resolvedAt, actions, owner, attention } = c.data
  const incoming = messages.filter((m) => m.role === 'customer').length
  return {
    id: c.id,
    awb: ndr.awb,
    name: maskName(ndr.customer.name),
    brand: ndr.brand,
    reason: ndr.reason_code,
    language: state.language,
    phase: state.phase,
    owner,
    attention,
    preview: preview(
      messages.at(-1)?.text ?? '',
      !!state.address || (ndr.reason_code === 'ADDRESS_ISSUE' && replied),
    ),
    updated: iso(c.updated),
    replied,
    escalated,
    actions,
    resolution: resolvedAt === undefined ? null : resolvedAt - c.opened,
    incoming,
    outbound: messages.length - incoming,
  }
}
export class Store {
  private readonly cipher
  constructor(
    readonly db: Sql,
    private readonly secret: string,
    private readonly sharedSandboxContact?: string,
  ) {
    this.cipher = vault(secret)
  }
  identity(purpose: Purpose, key: string) {
    return fingerprint(this.secret + ':' + purpose + ':' + key)
  }
  async tenant(purpose: Purpose, key: string) {
    const id = await this.identity(purpose, key)
    await this.db.run(
      'INSERT OR IGNORE INTO tenants(id,secret,purpose) VALUES (?,?,?)',
      id,
      await this.cipher.seal(id, key),
      purpose,
    )
    return id
  }
  async key(tenant: string) {
    const row = await this.db.first<{ secret: string }>('SELECT secret FROM tenants WHERE id=?', tenant)
    if (!row) throw new Error('Tenant unavailable')
    return this.cipher.open(tenant, row.secret)
  }
  async config(tenant: string, brand: string): Promise<BrandConfig> {
    const row = await this.db.first<{ config: string }>(
      'SELECT config FROM settings WHERE tenant=? AND brand=?',
      tenant,
      brand,
    )
    return row ? JSON.parse(row.config) : defaults
  }
  async lookup(where: string, ...args: string[]) {
    const row = await this.db.first<Stored>(
      'SELECT id,tenant,token,version,opened,updated,due,data FROM conversations WHERE ' + where,
      ...args,
    )
    return row && ({ ...row, data: JSON.parse(row.data) } as Conversation | undefined)
  }
  async get(id: string) {
    const c = await this.lookup('id=?', id)
    if (!c) throw new Error('Conversation unavailable')
    return c
  }
  async suppressed(c: Conversation) {
    return !!(await this.db.first(
      'SELECT 1 FROM suppression WHERE tenant=? AND contact=?',
      c.tenant,
      c.data.contact,
    ))
  }
  async prepare(
    tenant: string,
    ndr: Ndr,
    decision: Decision,
    now: number,
    config: BrandConfig,
  ): Promise<Query> {
    // The sandbox assigns one dummy phone to independent synthetic fixtures.
    // Never use that sentinel as a shared customer identity.
    const phone = ndr.customer.phone
    const scoped =
      !phone || (this.sharedSandboxContact && (await fingerprint(phone)) === this.sharedSandboxContact)
    const contact = await fingerprint(this.secret + ':' + tenant + ':' + (scoped ? ndr.awb : phone))
    const c: Conversation = {
      id: opaque(),
      tenant,
      token: opaque(),
      version: opaque(),
      opened: now,
      updated: now,
      due: now + config.reminderMinutes * 60000,
      data: {
        ndr: {
          ...ndr,
          customer: {
            ...ndr.customer,
            phone: maskPhone(ndr.customer.phone),
            name: maskName(ndr.customer.name),
          },
          address: { ...ndr.address, line1: '', pincode: '' },
        },
        owner: 'agent',
        state: decision.state,
        messages: [],
        timeline: [],
        requests: [],
        revision: 0,
        reminderCount: 0,
        replied: false,
        escalated: false,
        actions: [],
        attention: false,
        contact,
      },
    }
    event(c, 'NDR received')
    event(c, 'Conversation opened')
    event(c, 'Outreach generated')
    message(c, 'agent', decision.reply)
    event(c, 'Posted to web chat')
    if (decision.state.phase === 'ESCALATED') {
      c.data.escalated = c.data.attention = true
      c.due = null
    }
    return [
      `INSERT OR IGNORE INTO conversations
      (id,tenant,ndr,awb,token,brand,reason,opened,updated,version,due,summary,data)
      SELECT ?,?,?,?,?,?,?,?,?,?,?,?,? WHERE NOT EXISTS
      (SELECT 1 FROM suppression WHERE tenant=? AND contact=?)`,
      c.id,
      tenant,
      ndr.ndr_id,
      ndr.awb,
      c.token,
      ndr.brand,
      ndr.reason_code,
      now,
      now,
      c.version,
      c.due,
      JSON.stringify(summary(c)),
      JSON.stringify(c.data),
      tenant,
      contact,
    ]
  }
  // The fresh version is a commit marker. Every dependent statement in this
  // transaction is conditional on *our* compare-and-swap having succeeded.
  update(c: Conversation, marker: string, afterSuppression = false): Query {
    const query: Query = [
      `UPDATE conversations SET version=?,updated=?,due=?,summary=?,data=?
      WHERE id=? AND version=?`,
      marker,
      c.updated,
      c.due,
      JSON.stringify(summary(c)),
      JSON.stringify(c.data),
      c.id,
      c.version,
    ]
    if (!afterSuppression) {
      query[0] += ' AND NOT EXISTS (SELECT 1 FROM suppression WHERE tenant=? AND contact=?)'
      query.push(c.tenant, c.data.contact)
    }
    return query
  }

  async save(
    c: Conversation,
    change?: { create: Action; id: string } | { finish: Outcome; id: string; claim: string },
  ) {
    const marker = opaque()
    const queries: Query[] = [this.update(c, marker, c.data.state.phase === 'OPTED_OUT')]
    if (change && 'finish' in change) {
      queries[0][0] +=
        " AND EXISTS (SELECT 1 FROM operations WHERE id=? AND status IN ('in_flight','uncertain') AND claim=?)"
      queries[0].push(change.id, change.claim)
    }
    const committed = 'EXISTS (SELECT 1 FROM conversations WHERE id=? AND version=?)'
    if (change && 'create' in change) {
      queries.push([
        `INSERT INTO operations(id,tenant,conversation,awb,revision,action,status,updated)
        SELECT ?,?,?,?,?,?,'pending',? WHERE ` + committed,
        change.id,
        c.tenant,
        c.id,
        c.data.ndr.awb,
        c.data.revision,
        JSON.stringify(change.create),
        c.updated,
        c.id,
        marker,
      ])
      if (change.create.type === 'opt_out') {
        queries.push([
          'INSERT OR IGNORE INTO suppression SELECT ?,? WHERE ' + committed,
          c.tenant,
          c.data.contact,
          c.id,
          marker,
        ])
        queries.push([
          `UPDATE conversations SET due=NULL WHERE tenant=? AND due IS NOT NULL
          AND json_extract(data,'$.contact')=? AND ` + committed,
          c.tenant,
          c.data.contact,
          c.id,
          marker,
        ])
      }
    } else if (change) {
      queries.push([
        'UPDATE operations SET status=?,updated=?,claim=NULL WHERE id=? AND ' + committed,
        change.finish,
        c.updated,
        change.id,
        c.id,
        marker,
      ])
    }
    const [won] = await this.db.batch(queries)
    if (won) c.version = marker
    return !!won
  }
}
