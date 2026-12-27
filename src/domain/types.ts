export type Language = 'en' | 'hinglish' | 'hi' | 'ta'
export type Reason = 'CUSTOMER_NOT_REACHABLE' | 'ADDRESS_ISSUE' | 'FUTURE_DELIVERY_REQUESTED' | 'CUSTOMER_REFUSED' | 'COD_NOT_READY'
export interface Ndr {
  ndr_id: string
  awb: string
  brand: string
  reason_code: Reason
  courier_remark: string
  attempt_no: number
  attempted_at: string
  payment_mode: string
  cod_amount: number
  customer: { name: string; phone: string; preferred_language: Language | null }
  address: { line1: string; city: string; pincode: string }
}
export type Slot = 'morning' | 'afternoon' | 'evening'
export interface Address { line1: string; landmark: string; city: string; pincode: string }
export type Action =
  | { type: 'reattempt'; payload: { date: string; slot: Slot; note: string } }
  | { type: 'address_update'; payload: Address }
  | { type: 'prepaid'; payload: { mode: 'prepaid' } }
  | { type: 'rto'; payload: { reason: string } }
  | { type: 'opt_out'; payload: Record<string,never> }
export interface BrandConfig {
  tone: 'friendly' | 'formal'
  languages: Language[]
  actions: Exclude<Action['type'],'opt_out'>[]
  reminderMinutes: number
  escalationMinutes: number
}
export const defaults: BrandConfig = {
  tone: 'friendly', languages: ['en','hinglish','hi','ta'],
  actions: ['reattempt','address_update','prepaid','rto'], reminderMinutes: 30, escalationMinutes: 60
}
export type Phase = 'AWAITING_CUSTOMER' | 'COLLECTING_SCHEDULE' | 'COLLECTING_ADDRESS' | 'COLLECTING_PAYMENT_CHOICE' | 'AWAITING_CONFIRMATION' | 'WRITE_PENDING' | 'RESOLVED' | 'RTO_CONFIRMED' | 'ESCALATED' | 'OPTED_OUT' | 'CLOSED'
export interface State {
  phase: Phase
  language: Language
  pending?: Action
  address?: Partial<Address>
  serviceable?: boolean
  date?: string
  slot?: Slot
  refusalClarified?: boolean
}
export interface Decision {
  state: State
  reply: string
  execute?: Action
  intent?: Action['type'] | 'close_politely' | 'redirect' | 'no_promise' | 'clarify' | 'escalate'
  events?: string[]
}
export interface Context {
  ndr: Ndr
  now: Date
  config: BrandConfig
  serviceable: (pincode: string) => Promise<boolean>
}
export interface Tms {
  create?(reason:Reason,language:Language):Promise<Ndr>
  page(page: number): Promise<{items: Ndr[]; next: number | null}>
  find(awb: string): Promise<Ndr | null>
  serviceable(pincode: string): Promise<boolean>
  write(awb: string, action: Action, key: string): Promise<void>
  applied(awb: string, action: Action, key: string): Promise<boolean>
}
