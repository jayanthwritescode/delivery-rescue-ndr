import { useCallback, useEffect, useRef, useState, type ReactNode } from 'react'
import { AlertCircle, Check, Copy, LoaderCircle } from 'lucide-react'
import type { Action, Language, Phase, Reason } from '../domain/types.js'

export const languages: Record<Language, string> = {
  en: 'English', hi: 'Hindi', ta: 'Tamil', hinglish: 'Hinglish',
}
export const reasons: Record<Reason, string> = {
  CUSTOMER_NOT_REACHABLE: 'Customer unreachable', ADDRESS_ISSUE: 'Address issue',
  FUTURE_DELIVERY_REQUESTED: 'Later delivery requested', CUSTOMER_REFUSED: 'Customer refused',
  COD_NOT_READY: 'Cash unavailable',
}
export const actions: Record<Action['type'], string> = {
  reattempt: 'Delivery reattempt', address_update: 'Address update', rto: 'Return to origin',
  opt_out: 'Opt-out', prepaid: 'Switch to prepaid',
}
export const phases: Record<Phase, string> = {
  AWAITING_CUSTOMER: 'Awaiting reply', COLLECTING_SCHEDULE: 'Scheduling',
  COLLECTING_ADDRESS: 'Confirming address', COLLECTING_PAYMENT_CHOICE: 'Payment choice',
  AWAITING_CONFIRMATION: 'Awaiting confirmation', WRITE_PENDING: 'Verifying write',
  RESOLVED: 'Resolved', RTO_CONFIRMED: 'Return confirmed', ESCALATED: 'Needs attention',
  OPTED_OUT: 'Opted out', CLOSED: 'Closed',
}
export function Status({phase, human}: {phase: Phase; human: boolean}) {
  const owned = human && phase !== 'OPTED_OUT'
  const tone = owned ? 'info' :
    ['RTO_CONFIRMED', 'OPTED_OUT'].includes(phase) ? 'danger' :
    phase === 'RESOLVED' ? 'success' :
    ['WRITE_PENDING', 'ESCALATED'].includes(phase) ? 'warning' :
    ['CLOSED', 'AWAITING_CUSTOMER'].includes(phase) ? 'muted' : 'info'
  return <span className={`status ${tone}`}><i className="dot" />{owned ? 'Operator' : phases[phase]}</span>
}

export const formatNumber = (n: number) => n.toLocaleString('en-IN', {maximumFractionDigits: 2})
export const rupees = (n: number) => '₹' + formatNumber(n)
const fmt = (opts: Intl.DateTimeFormatOptions) => new Intl.DateTimeFormat('en-IN', {
  timeZone: 'Asia/Kolkata', ...opts,
})
const clock = fmt({hour: '2-digit', minute: '2-digit', hour12: false})
const calendar = fmt({day: 'numeric', month: 'short'})
const full = fmt({dateStyle: 'medium', timeStyle: 'short'})
const dayKey = fmt({year:'numeric', month:'numeric', day:'numeric'})
type Stamp = number | string
export const time = (at: Stamp) => clock.format(new Date(at))
export const dateTime = (at: Stamp) => full.format(new Date(at)) + ' IST'
export const sameDay = (a: Stamp, b: Stamp) => dayKey.format(new Date(a)) === dayKey.format(new Date(b))
export function day(at: Stamp) {
  if (sameDay(at, Date.now())) return 'Today'
  if (sameDay(at, Date.now() - 86_400_000)) return 'Yesterday'
  return calendar.format(new Date(at))
}
export function When({at, compact = false}: {at: Stamp; compact?: boolean}) {
  const text = compact && !sameDay(at, Date.now()) ? calendar.format(new Date(at)) : time(at)
  return <time dateTime={new Date(at).toISOString()} title={dateTime(at)}>{text}</time>
}
export function Avatar({name, seed, large = false}: {name: string; seed: string; large?: boolean}) {
  const letters = name.match(/(?:^|\s)\p{L}/gu)?.map(c => c.trim()).slice(0, 2).join('').toUpperCase()
  const color = [...seed].reduce((acc, ch) => acc + ch.charCodeAt(0), 0) % 6
  return <span aria-hidden className={`avatar av-${color} ${large ? 'big' : ''}`}>{letters || 'C'}</span>
}
export function Loading({children = 'Loading…'}: {children?: ReactNode}) {
  return <div className="state" role="status"><LoaderCircle className="spinner" />{children}</div>
}
export function Notice({children, retry}: {children: ReactNode; retry?: () => void}) {
  return <div className="note tint danger spread" role="alert">
    <span className="row"><AlertCircle/>{children}</span>
    {retry && <button className="link" onClick={retry}>Retry</button>}
  </div>
}
export function CopyButton({value}: {value: string}) {
  const [copied, setCopied] = useState(false)
  const [failed, setFailed] = useState(false)
  useEffect(() => {
    if (!copied && !failed) return
    const timer = setTimeout(() => { setCopied(false); setFailed(false) }, 2400)
    return () => clearTimeout(timer)
  }, [copied, failed])
  return failed ? <span className="mini danger" role="alert">Select to copy</span> :
    <button className="icon-btn flat small" title={copied ? 'Copied' : 'Copy AWB'} aria-label="Copy AWB" onClick={async () => {
      try { await navigator.clipboard.writeText(value); setCopied(true) }
      catch { setFailed(true) }
    }}>{copied ? <Check className="success"/> : <Copy/>}</button>
}
export function errorText(error: unknown) {
  return error instanceof Error ? error.message : 'Could not reach Relay. Please try again.'
}

// A changed key never renders the previous shipment, even if an older request resolves late.
export function useFeed<T>(key: string, load: () => Promise<T>, interval = 4500) {
  const loader = useRef(load)
  loader.current = load
  const [version, setVersion] = useState(0)
  const refresh = useCallback(() => setVersion(v => v + 1), [])
  const [result, setResult] = useState<{key: string; data?: T; error?: string}>({key: ''})
  const replace = useCallback((data: T) => {
    setResult({key, data})
    refresh()
  }, [key, refresh])
  useEffect(() => {
    if (!key) return
    let cancelled = false
    let timer: ReturnType<typeof setTimeout>
    async function update() {
      try {
        const data = await loader.current()
        if (!cancelled) setResult({key, data})
      } catch (err) {
        if (!cancelled) setResult(old => ({key, data: old.key === key ? old.data : undefined, error: errorText(err)}))
      }
      if (!cancelled && interval > 0 && !document.hidden) timer = setTimeout(update, interval)
    }
    function onFocus() {
      if (document.visibilityState === 'visible' && interval > 0) refresh()
      else clearTimeout(timer)
    }
    void update()
    document.addEventListener('visibilitychange', onFocus)
    return () => {
      cancelled = true
      clearTimeout(timer)
      document.removeEventListener('visibilitychange', onFocus)
    }
  }, [key, version, interval, refresh])
  return {data: result.key === key ? result.data : undefined, error: result.key === key ? result.error : undefined, refresh, replace}
}
