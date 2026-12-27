import type { Action, Context, Decision, Language, State } from './types.js'
import { addressRelated, completeAddress, extractAddress, validLine } from './address.js'
import { suggestIntent } from './intent.js'
import {
  agrees, asksForHuman, confirmsAction, declines, detectLanguage, disallowedPromise, hostile,
  isOptOut, language, normalize, outOfScope, refusal, wantsPrepaid,
} from './language.js'
import { choices, invalidDate, renderAction, say } from './responses.js'
import { deliveryDates, parseSchedule } from './schedule.js'

export { isOptOut }

export function validDate(date: string, now: Date) {
  return deliveryDates(now).includes(date)
}

function escalate(l: Language): Decision {
  return { state: { language: l, phase: 'ESCALATED' }, reply: say(l, 'escalated'), intent: 'escalate' }
}

function allowed(ctx: Context, type: Action['type']) {
  return type === 'opt_out' || ctx.config.actions.includes(type)
}

export function opening(ctx: Context): Decision {
  const { ndr, config } = ctx
  const l = language(config.languages, ndr.customer.preferred_language)
  const intro = say(l, config.tone) + ' ' + say(l, 'intro', { brand: ndr.brand }) + ' '
  const state: State = { language: l, phase: 'AWAITING_CUSTOMER' }
  let question = say(l, 'redirect')
  switch (ndr.reason_code) {
    case 'ADDRESS_ISSUE': {
      if (!allowed(ctx, 'address_update')) break
      const issue = /pin/i.test(ndr.courier_remark) ? 'mismatch'
        : /landmark/i.test(ndr.courier_remark) ? 'missingLandmark' : 'missingHouse'
      question = say(l, issue) + ' ' + say(l, 'address')
      state.phase = 'COLLECTING_ADDRESS'
      break
    }
    case 'COD_NOT_READY':
      question = choices(config, l)
      state.phase = 'COLLECTING_PAYMENT_CHOICE'
      break
    case 'CUSTOMER_REFUSED':
      if (allowed(ctx, 'rto')) question = say(l, 'clarify')
      break
    case 'FUTURE_DELIVERY_REQUESTED':
    case 'CUSTOMER_NOT_REACHABLE':
      if (allowed(ctx, 'reattempt')) {
        question = (ndr.reason_code === 'FUTURE_DELIVERY_REQUESTED' ? say(l, 'later') + ' ' : '') + say(l, 'when')
        state.phase = 'COLLECTING_SCHEDULE'
      }
      break
  }
  return { state, reply: intro + question }
}

export function reminder(state: State, ctx: Context) {
  if (!['AWAITING_CUSTOMER', 'COLLECTING_ADDRESS', 'COLLECTING_PAYMENT_CHOICE', 'COLLECTING_SCHEDULE'].includes(state.phase)) return ''
  return say(language(ctx.config.languages, state.language), 'reminder', { brand: ctx.ndr.brand })
}

// The only transition which accepts a customer's confirmation. An affirmative
// turn cannot also introduce entities, change intent or resolve a stale proposal.
function confirm(state: State, action: Action, ctx: Context): Decision {
  const l = state.language
  if (!allowed(ctx, action.type)) return escalate(l)
  if (action.type === 'reattempt' && !validDate(action.payload.date, ctx.now)) {
    return {
      state: { phase: 'COLLECTING_SCHEDULE', language: l, slot: action.payload.slot },
      intent: 'clarify', reply: invalidDate(l, ctx), events: ['Schedule unavailable'],
    }
  }
  if (action.type === 'address_update' && (!state.serviceable || !completeAddress(action.payload) || state.address?.pincode !== action.payload.pincode)) {
    return { state: { ...state, phase: 'COLLECTING_ADDRESS', pending: undefined }, reply: say(l, 'check'), intent: 'clarify' }
  }
  return {
    state: { ...state, phase: 'WRITE_PENDING' }, reply: '', execute: action,
    intent: action.type, events: ['Customer confirmed'],
  }
}

function propose(state: State, pending: Action, ctx: Context, events: string[] = []): Decision {
  if (!allowed(ctx, pending.type)) return escalate(state.language)
  return {
    state: { ...state, phase: 'AWAITING_CONFIRMATION', pending },
    reply: renderAction(state.language, pending),
    intent: pending.type, events: [...events, 'Confirmation requested'],
  }
}

function collectSchedule(prev: State, parsed: ReturnType<typeof parseSchedule>, ctx: Context): Decision {
  const l = prev.language
  if (!allowed(ctx, 'reattempt')) return escalate(l)
  const base: State = { language: l, phase: 'COLLECTING_SCHEDULE' }
  if (parsed.ambiguous) {
    return { state: base, reply: say(l, 'ambiguous'), intent: 'clarify', events: ['Schedule ambiguous'] }
  }
  const continuing = prev.phase === 'COLLECTING_SCHEDULE' || prev.pending?.type === 'reattempt'
  const date = parsed.date ?? (continuing ? prev.date : undefined)
  const slot = parsed.slot ?? (continuing ? prev.slot : undefined)
  const state = { ...base, date, slot }
  if (date && !validDate(date, ctx.now)) {
    return {
      state: { ...base, slot }, reply: invalidDate(l, ctx), intent: 'clarify',
      events: ['Schedule unavailable'],
    }
  }
  if (!date || !slot) {
    const reply = date ? say(l, 'slot', { date }) : slot ? say(l, 'date') : say(l, 'when')
    return { state, reply, intent: 'clarify' }
  }
  return propose(state, { type: 'reattempt', payload: { date, slot, note: 'Customer confirmed in Dellivery chat' } }, ctx, ['Schedule extracted'])
}

async function collectAddress(prev: State, text: string, ctx: Context): Promise<Decision> {
  const l = prev.language
  if (!allowed(ctx, 'address_update')) return escalate(l)
  const { fields, pinSupplied } = extractAddress(text, prev.address ?? {}, ctx.ndr.address.city)
  const state: State = { language: l, phase: 'COLLECTING_ADDRESS', address: fields }
  const events: string[] = ['Address details collected']
  const ask = (reply: string): Decision => ({ state, reply, intent: 'clarify', events })
  if (fields.pincode) {
    if (!/^[1-9]\d{5}$/.test(fields.pincode)) {
      state.serviceable = false
      events.push('Pincode format rejected')
      return ask(say(l, 'badPin'))
    }
    if (prev.serviceable && !pinSupplied && fields.pincode === prev.address?.pincode) {
      state.serviceable = true
    } else {
      try {
        state.serviceable = await ctx.serviceable(fields.pincode)
      } catch {
        events.push('Pincode verification unavailable')
        return ask(say(l, 'check'))
      }
      if (!state.serviceable) {
        events.push('Pincode not serviceable')
        return ask(say(l, 'unserved'))
      }
      events.push('Pincode verified')
    }
  }
  if (!validLine(fields.line1)) return ask(say(l, 'line'))
  if (!fields.landmark) return ask(say(l, 'landmark'))
  if (!fields.city) return ask(say(l, 'city'))
  if (!completeAddress(fields)) return ask(say(l, 'pin'))
  return propose(state, { type: 'address_update', payload: fields }, ctx, events)
}

export async function respond(previous: State, raw: string, ctx: Context): Promise<Decision> {
  if (previous.phase === 'OPTED_OUT') return { state: previous, reply: '' }
  const text = normalize(raw)
  const l = language(ctx.config.languages, detectLanguage(text, previous.language))
  if (isOptOut(text)) {
    return {
      state: { phase: 'OPTED_OUT', language: l }, intent: 'opt_out',
      execute: { type: 'opt_out', payload: {} }, reply: say(l, 'stop'), events: ['Opt-out received'],
    }
  }
  if (['CLOSED', 'ESCALATED', 'WRITE_PENDING'].includes(previous.phase)) return { state: previous, reply: '' }
  const state: State = { ...previous, language: l }
  const fresh: State = { phase: 'AWAITING_CUSTOMER', language: l }
  const redirect = (): Decision => ({ state: fresh, reply: say(l, 'redirect'), intent: 'redirect' })
  if (hostile(text)) return { state: { ...fresh, phase: 'CLOSED' }, intent: 'close_politely', reply: say(l, 'abuse') }
  if (disallowedPromise(text)) return { state: fresh, intent: 'no_promise', reply: say(l, 'noPromise') }
  if (outOfScope(text)) return redirect()
  if (asksForHuman(text)) return escalate(l)
  if (agrees(text) || (state.pending && confirmsAction(text, state.pending))) {
    if (state.phase === 'AWAITING_CONFIRMATION' && state.pending) return confirm(state, state.pending, ctx)
    if (state.phase === 'RESOLVED' || state.phase === 'RTO_CONFIRMED') return { state, intent: 'clarify', reply: say(l, 'done') }
    if (state.phase === 'COLLECTING_PAYMENT_CHOICE') return { state, intent: 'clarify', reply: choices(ctx.config, l) }
    if (state.phase === 'COLLECTING_ADDRESS') return { state, intent: 'clarify', reply: say(l, 'address') }
    return { state, intent: 'clarify', reply: allowed(ctx, 'reattempt') ? say(l, 'when') : say(l, 'redirect') }
  }
  if (declines(text)) {
    // Preserve correctable fields while invalidating any permission to write.
    let draft = fresh
    if (state.pending?.type === 'address_update') draft = { ...state, pending: undefined, phase: 'COLLECTING_ADDRESS' }
    if (state.pending?.type === 'reattempt') draft = { ...state, pending: undefined, phase: 'COLLECTING_SCHEDULE' }
    return { state: draft, intent: 'clarify', reply: say(l, 'revise'), events: ['Proposal declined'] }
  }
  const schedule = parseSchedule(text, ctx.now)
  const hasSchedule = !!(schedule.date || schedule.slot || schedule.ambiguous)
  const returnIntent = refusal(text)
  const payment = wantsPrepaid(text)
  const address = addressRelated(text)

  // Resolve competing instructions by asking for clarification. Explicit delivery
  // plans take precedence over a negated cancellation.
  if (returnIntent === 'explicit' && (hasSchedule || payment)) return redirect()
  if (returnIntent === 'explicit' || (returnIntent === 'uncertain' && state.refusalClarified)) {
    return propose(fresh, { type: 'rto', payload: { reason: 'Customer requested and confirmed return' } }, ctx)
  }
  if (returnIntent === 'uncertain') {
    return { state: { ...fresh, refusalClarified: true }, intent: 'clarify', reply: say(l, 'clarify') }
  }
  if (payment && hasSchedule) return redirect()
  if (payment) {
    if (ctx.ndr.payment_mode.toLowerCase() === 'prepaid') return redirect()
    return propose(fresh, { type: 'prepaid', payload: { mode: 'prepaid' } }, ctx)
  }
  if (hasSchedule && address && /\d{5,}|\b(?:flat|pincode|landmark|house no)\b/i.test(text)) {
    // Street names and house numbers can resemble a weekday or numeric date.
    // Never schedule and correct the address in a single turn.
    if (schedule.slot || /\b(?:deliver|come|schedule|tomorrow|today|kal|parso)\b|நாளை|कल|आज/i.test(text)) return redirect()
    return collectAddress(state, text, ctx)
  }
  if (hasSchedule) return collectSchedule(state, schedule, ctx)
  if (returnIntent === 'negated') return { state: fresh, intent: 'clarify', reply: say(l, 'revise') }
  if (address || state.phase === 'COLLECTING_ADDRESS' || (state.pending?.type === 'address_update' && /\d/.test(text))) {
    return collectAddress(state, text, ctx)
  }

  // Classifications may ask follow-up questions only. Any previous confirmation expires.
  const suggestion = suggestIntent(text)
  if (suggestion === 'schedule' || /\b(?:reschedule|redeliver|reattempt|deliver again|come again|try again|deliver it)\b|दोबारा|மீண்டும்/i.test(text)) {
    return collectSchedule(fresh, schedule, ctx)
  }
  if (suggestion === 'address') {
    return allowed(ctx, 'address_update')
      ? { state: { ...fresh, phase: 'COLLECTING_ADDRESS' }, intent: 'clarify', reply: say(l, 'address') }
      : escalate(l)
  }
  if (suggestion === 'payment' || /\b(?:cash|pay|payment|money|cod)\b|भुगतान|नकद|பணம்/i.test(text)) {
    return { state: { ...fresh, phase: 'COLLECTING_PAYMENT_CHOICE' }, intent: 'clarify', reply: choices(ctx.config, l) }
  }
  if (suggestion === 'refusal') return { state: fresh, intent: 'clarify', reply: say(l, 'clarify') }
  return redirect()
}

export function result(state: State, action: Action, status: 'succeeded' | 'failed' | 'uncertain', _ctx: Context): Decision {
  const l = state.language
  if (action.type === 'opt_out' || state.phase === 'OPTED_OUT') {
    return { state: { language: l, phase: 'OPTED_OUT' }, intent: 'opt_out', reply: '' }
  }
  if (status !== 'succeeded') {
    return { state: { ...state, phase: 'ESCALATED' }, intent: 'escalate', reply: say(l, status) }
  }
  return {
    state: { ...state, pending: undefined, phase: action.type === 'rto' ? 'RTO_CONFIRMED' : 'RESOLVED' },
    intent: action.type, reply: renderAction(l, action, true),
  }
}
