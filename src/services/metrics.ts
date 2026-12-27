import type { Conversation, Operation, Store, Summary } from '../db/store.js'
import { summary, iso } from '../db/store.js'
import type { Dashboard, Detail, Filters, Metrics, Row } from '../web-api.js'
import type { Ingestion } from './ingestion.js'

export function rates(env: Record<string, string | undefined>): Metrics['rates'] {
  function read(key: string, fallback: number) {
    const n = Number(env[key])
    return Number.isFinite(n) && n >= 0 ? n : fallback
  }
  return {
    outbound: read('COST_OUTBOUND', 0),
    inference: read('COST_INFERENCE', 0),
    infrastructure: read('COST_INFRA', 0.05),
    human: read('COST_HUMAN', 5),
  }
}

type Timed = Summary & { opened: number }

// A second failed attempt can create another NDR for an existing shipment.
// Aggregate flags and elapsed time by AWB, but count actual channel usage.
function shipments(rows: Timed[]) {
  const distinct = new Map<string, Timed>()
  for (const row of rows) {
    const prior = distinct.get(row.awb)
    if (!prior) {
      distinct.set(row.awb, row)
      continue
    }
    const opened = Math.min(prior.opened, row.opened)
    const resolved = Math.min(
      prior.resolution === null ? Infinity : prior.opened + prior.resolution,
      row.resolution === null ? Infinity : row.opened + row.resolution,
    )
    distinct.set(row.awb, {
      ...prior,
      opened,
      resolution: Number.isFinite(resolved) ? resolved - opened : null,
      actions: [...new Set([...prior.actions, ...row.actions])],
      replied: prior.replied || row.replied,
      attention: prior.attention || row.attention,
      escalated: prior.escalated || row.escalated,
      outbound: prior.outbound + row.outbound,
      incoming: prior.incoming + row.incoming,
    })
  }
  return distinct
}

export function measure(rows: Timed[], costs: Metrics['rates'], pending: number, failed: number): Metrics {
  const distinct = shipments(rows)
  const m: Metrics = {
    rates: costs,
    total: distinct.size,
    contacted: 0,
    replied: 0,
    resolved: 0,
    rescued: 0,
    rto: 0,
    escalated: 0,
    attention: 0,
    medianMinutes: null,
    costPerRescue: null,
    estimatedCost: 0,
    byAction: {},
    byLanguage: {},
    byReason: {},
    pending,
    failed,
  }
  const times: number[] = []
  function count(obj: Record<string, number>, key: string) {
    obj[key] = (obj[key] ?? 0) + 1
  }
  for (const row of rows) {
    count(m.byReason, row.reason)
    count(m.byLanguage, row.language)
  }
  for (const row of distinct.values()) {
    if (row.outbound) m.contacted++
    if (row.replied) m.replied++
    if (row.escalated) m.escalated++
    if (row.attention) m.attention++
    if (row.resolution !== null) {
      m.resolved++
      times.push(row.resolution / 60000)
    }
    if (row.actions.includes('rto')) m.rto++
    if (row.actions.some((a) => ['reattempt', 'address_update', 'prepaid'].includes(a))) m.rescued++
    for (const action of row.actions) count(m.byAction, action)
    m.estimatedCost +=
      costs.outbound * row.outbound +
      costs.inference * row.incoming +
      costs.infrastructure +
      costs.human * Number(row.escalated)
  }
  times.sort((a, b) => a - b)
  if (times.length)
    m.medianMinutes = (times[Math.floor(times.length / 2)] + times[Math.floor((times.length - 1) / 2)]) / 2
  m.costPerRescue = m.rescued ? m.estimatedCost / m.rescued : null
  return m
}

export function row(s: Summary): Row {
  const { id, awb, name, brand, reason, language, phase, owner, preview, updated, attention } = s
  return { id, awb, name, brand, reason, language, phase, owner, preview, updated, attention }
}
export async function dashboard(
  sync: Ingestion,
  filters: Filters,
  costs: Metrics['rates'],
): Promise<Dashboard> {
  const { tenant, desk } = sync
  const [data, ops, status] = await Promise.all([
    desk.store.db.all<{ summary: string; opened: number }>(
      'SELECT summary,opened FROM conversations WHERE tenant=? ORDER BY updated DESC',
      tenant,
    ),
    desk.store.db.all<{ status: string; n: number }>(
      'SELECT status,COUNT(*) AS n FROM operations WHERE tenant=? GROUP BY status',
      tenant,
    ),
    sync.status(),
  ])
  const all: Timed[] = data.map((x) => ({ ...JSON.parse(x.summary), opened: x.opened }))
  const counts = Object.fromEntries(ops.map((o) => [o.status, o.n]))
  const metrics = measure(
    all,
    costs,
    (counts.pending ?? 0) + (counts.in_flight ?? 0) + (counts.uncertain ?? 0),
    counts.failed ?? 0,
  )
  const q = filters.q?.trim().toLowerCase()
  const matches = all.filter((r) => {
    if (q && ![r.awb, r.brand, r.name, r.id].some((v) => v.toLowerCase().includes(q))) return false
    return (['brand', 'reason', 'phase', 'owner', 'language', 'attention'] as const).every(
      (k) => !filters[k] || String(r[k]) === filters[k],
    )
  })
  const offset = Math.max(0, Number(filters.offset) || 0)
  const limit = Math.max(1, Math.min(200, Number(filters.limit) || 50))
  return {
    sync: status,
    brands: [...new Set(all.map((r) => r.brand))].sort(),
    metrics,
    count: matches.length,
    rows: matches.slice(offset, offset + limit).map(row),
  }
}
export async function detail(store: Store, c: Conversation): Promise<Detail> {
  const { ndr, state, messages, timeline } = c.data
  const ops = await store.db.all<Operation>(
    'SELECT * FROM operations WHERE conversation=? ORDER BY revision',
    c.id,
  )
  return {
    ...row(summary(c)),
    nextDue: c.due ? iso(c.due) : undefined,
    reminderCount: c.data.reminderCount,
    token: c.token,
    phone: ndr.customer.phone,
    city: ndr.address.city,
    remark: ndr.courier_remark,
    attempt: ndr.attempt_no,
    attemptedAt: ndr.attempted_at,
    paymentMode: c.data.actions.includes('prepaid') ? 'PREPAID_PENDING' : ndr.payment_mode,
    amount: ndr.cod_amount,
    state,
    messages,
    timeline,
    operations: ops.map((o) => ({
      type: JSON.parse(o.action).type,
      status: o.status,
      attempts: o.attempts,
      at: iso(o.updated),
    })),
  }
}
