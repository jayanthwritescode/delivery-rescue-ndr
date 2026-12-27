import type { BrandConfig, Language, Phase, Reason, State, Action, Slot } from './domain/types.js'
export type Owner = 'agent' | 'human'
export interface Row {
  id: string
  awb: string
  name: string
  brand: string
  reason: Reason
  language: Language
  phase: Phase
  owner: Owner
  preview: string
  updated: string
  attention: boolean
}
export interface Message {
  role: 'agent' | 'customer' | 'operator'
  text: string
  at: string
}
export interface Chat {
  reason?: Reason
  allowed?: BrandConfig['actions']
  date?: string
  slot?: Slot
  brand: string
  awb: string
  language: Language
  phase: Phase
  owner: Owner
  messages: Message[]
}
export interface Detail extends Row {
  token: string
  nextDue?: string
  reminderCount?: number
  phone: string
  city: string
  remark: string
  attempt: number
  attemptedAt: string
  paymentMode: string
  amount: number
  state: State
  messages: Message[]
  timeline: { at: string; text: string }[]
  operations: { type: Action['type']; status: string; attempts: number; at: string }[]
}
export interface Metrics {
  total: number
  contacted: number
  replied: number
  resolved: number
  rescued: number
  rto: number
  escalated: number
  attention: number
  medianMinutes: number | null
  costPerRescue: number | null
  estimatedCost: number
  rates: { outbound: number; inference: number; infrastructure: number; human: number }
  byReason: Record<string, number>
  byLanguage: Record<string, number>
  byAction: Record<string, number>
  pending: number
  failed: number
}
export interface Dashboard {
  sync: { running: boolean; last: string | null; page: number; error: string | null; connected: boolean }
  brands: string[]
  metrics: Metrics
  rows: Row[]
  count: number
}
export type Filters = Partial<
  Record<
    'q' | 'brand' | 'reason' | 'language' | 'phase' | 'owner' | 'attention' | 'offset' | 'limit',
    string
  >
>
async function request<T>(path: string, body?: unknown): Promise<T> {
  const r = await fetch(
    '/api/' + path,
    body === undefined
      ? {}
      : {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify(body),
        },
  )
  if (!r.ok) throw new Error((await r.json().catch(() => ({}))).error || 'Request failed')
  return r.json()
}
export const api = {
  create: (reason: Reason, language: Language) => request<Detail>('demo', { reason, language }),
  dashboard: (filters: Filters = {}) => request<Dashboard>('desk?' + new URLSearchParams(filters)),
  detail: (id: string) => request<Detail>('desk/' + id),
  verify: (id: string) => request<Detail>('desk/' + id + '/verify', {}),
  sync: () => request<{ ok: boolean }>('sync', {}),
  owner: (id: string, owner: Owner) => request<Detail>('desk/' + id + '/owner', { owner }),
  reply: (id: string, text: string) => request<Detail>('desk/' + id + '/reply', { text }),
  settings: (brand: string) => request<BrandConfig>('settings?brand=' + encodeURIComponent(brand)),
  save: (brand: string, config: BrandConfig) => request<BrandConfig>('settings', { brand, config }),
  chat: (token: string) => request<Chat>('chat/' + token),
  send: (token: string, text: string, messageId = crypto.randomUUID()) =>
    request<Chat>('chat/' + token, { text, messageId }),
}
