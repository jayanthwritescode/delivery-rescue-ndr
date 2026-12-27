// Calendar arithmetic uses synthetic UTC midnights for the civil dates in India.
// Never construct a JS Date from a customer's locale-dependent date string.
const ist = new Intl.DateTimeFormat('en-CA', {
  year: 'numeric', month: '2-digit', day: '2-digit', timeZone: 'Asia/Kolkata',
})
export function todayIST(now: Date) {
  return ist.format(now)
}

export function shift(day: string, delta: number) {
  const date = new Date(day + 'T00:00:00Z')
  date.setUTCDate(date.getUTCDate() + delta)
  return date.toISOString().slice(0, 10)
}

export function deliveryDates(now: Date) {
  const first = todayIST(now)
  return [0, 1, 2, 3].map(n => shift(first, n))
    .filter(date => new Date(date).getUTCDay() !== 0)
}

const days = [
  /\bsun(?:day)?\b|रविवार|ஞாயிறு/i,
  /\bmon(?:day)?\b|सोमवार|திங்கள்/i,
  /\btue(?:s(?:day)?)?\b|मंगलवार|செவ்வாய்/i,
  /\bwed(?:nesday)?\b|बुधवार|புதன்/i,
  /\bthu(?:rs?(?:day)?)?\b|गुरुवार|बृहस्पतिवार|வியாழன்/i,
  /\bfri(?:day)?\b|शुक्रवार|வெள்ளி/i,
  /\bsat(?:urday)?\b|शनिवार|சனி/i,
]
const relative: [RegExp, number][] = [
  [/\b(?:day\s+after\s+(?:tom+or+o+w?|tmrw|tomrw)|pars+o+[nm]?|parsu|parso[nm]?)\b|परसों?|நாளை\s*மறு\s*நாள்|மறுநாள்/i, 2],
  [/\b(?:tom+or+o+w?|tomm?row|tomrw|tmrw?|tmw|kal+|kaal)\b|कल|நாளை/i, 1],
  [/\b(?:today|aaj|aj|tonight)\b|आज|இன்று|இன்னைக்கு/i, 0],
  [/\b(?:yesterday|last week)\b|बीते कल|நேற்று/i, -1],
]
const slots = {
  morning: /\b(?:mornin[g]?|mrng|morn|sub[ah]+|savera|savere)\b|सुबह|सवेरे|காலை/i,
  afternoon: /\b(?:after\s*noo?n|aftrnoon|noon|dop[ae]?h?[ae]r|dupehar)\b|दोपहर|மதியம்|பிற்பகல்/i,
  evening: /\b(?:evenin[g]?|eve|evng|evg|sha+m|saam)\b|शाम|सायंकाल|மாலை/i,
}
type TimeSlot = keyof typeof slots

const months = ['jan','feb','mar','apr','may','jun','jul','aug','sep','oct','nov','dec']
const monthName = '(jan(?:uary)?|feb(?:ruary)?|mar(?:ch)?|apr(?:il)?|may|jun(?:e)?|jul(?:y)?|aug(?:ust)?|sep(?:tember|t)?|oct(?:ober)?|nov(?:ember)?|dec(?:ember)?)'
const named = new RegExp('\\b(\\d{1,2})(?:st|nd|rd|th)?\\s+(?:of\\s+)?' + monthName + '(?:,?\\s+(\\d{4}))?\\b', 'i')
const monthFirst = new RegExp('\\b' + monthName + '\\s+(\\d{1,2})(?:st|nd|rd|th)?(?:,?\\s+(\\d{4}))?\\b', 'i')

function absoluteDate(text: string, first: string): string | undefined {
  const iso = text.match(/\b(\d{4})[-/](\d{1,2})[-/](\d{1,2})\b/)
  const dmy = text.match(/\b(\d{1,2})[-/.](\d{1,2})(?:[-/.](\d{4}|\d{2}))?\b/)
  const dm = text.match(named)
  const md = text.match(monthFirst)
  if (!iso && !dmy && !dm && !md) return
  const year = iso?.[1] ?? dmy?.[3] ?? dm?.[3] ?? md?.[3]
  const month = iso?.[2] ?? dmy?.[2] ?? String(1 + months.indexOf((dm?.[2] ?? md?.[1] ?? '').slice(0, 3).toLowerCase()))
  const day = iso?.[3] ?? dmy?.[1] ?? dm?.[1] ?? md?.[2] ?? ''
  const inferYear = Number(first.slice(0, 4)) + (first.slice(5, 7) === '12' && +month === 1 ? 1 : 0)
  return [year?.padStart(4, '20') ?? inferYear, month.padStart(2, '0'), day.padStart(2, '0')].join('-')
}

// A date and slot can describe when delivery is impossible. Keep these rules
// shared between rejection of a sole date and interpretation of corrections.
const refusals = [
  /\b(?:do not|don'?t|never) (?:come|send|deliver|schedule|reschedule|book|attempt|try)\b/i,
  /\b(?:not|won'?t|can'?t|cannot|isn'?t|doesn'?t) (?:be )?(?:free|available|possible|home|at home|in town|around|suitable|convenient|work|suit|do|make|take|receive|come)\b/i,
  /\b(?:unavailable|unable to|out of town|away from home)\b/i,
  /\b(?:not|never|don'?t|cannot|can'?t|no)\s+(?:on |in the )?(?:today|tom\w*|morning|evening|afternoon|day after|mon\w*|tue\w*|wed\w*|thu\w*|fri\w*|sat\w*|sun\w*)/i,
  /\b(?:kal|aaj|parso|shaam|subah|dopahar)(?: ko| mein| ghar pe| available)? (?:nahi|nhi|mat aana)/i,
  /(?:कल|आज|परसों|सुबह|दोपहर|शाम)(?: को| में| घर पर| संभव)? (?:नहीं|मत आ)/,
  /(?:நாளை|இன்று|காலை|மாலை|மதியம்) (?:வேண்டாம்|முடியாது|வராதீர்கள்)/,
]
const rejectsTime = (text: string) => refusals.some(pattern => pattern.test(text))

function requestedTime(text: string) {
  // A past missed visit or an explicitly rejected time is not a scheduling choice.
  // Only discard it if the customer gives another, independently legible option.
  const clauses = text.split(/[.,;।]|\b(?:but|instead|rather)\b/i).map(s => s.trim()).filter(Boolean)
  if (clauses.length > 1) {
    const live = clauses.filter(c => !rejectsTime(c) && !/\b(?:missed|yesterday|cannot|can'?t|didn't|was away)\b/i.test(c))
    if (live.length === 1) {
      const hasDay = (s: string) => relative.some(([regex]) => regex.test(s))
      const hasSlot = (s: string) => Object.values(slots).some(pattern => pattern.test(s))
      // Never fill a rejected day or slot from an existing proposal.
      if (hasDay(live[0]) === hasDay(text) && hasSlot(live[0]) === hasSlot(text)) return live[0]
    }
  }
  return text
}

export function parseSchedule(raw: string, now: Date) {
  const text = requestedTime(raw)
  const first = todayIST(now)
  const possibilities = new Set<string>()
  // Consume longer alternatives before looking for overlapping day words.
  let remaining = text
  for (const [pattern, interval] of relative) {
    if (!pattern.test(remaining)) continue
    possibilities.add(shift(first, interval))
    remaining = remaining.replace(pattern, ' ')
  }
  const offset = text.match(/\b(?:in|after)\s+(\d+|one|two|three|four)\s+days?\b|\b(\d+)\s+din\s+baad|([0-9]+)\s*(?:दिन बाद|நாள் கழித்து)/i)
  if (offset) {
    const word = (offset[1] ?? offset[2] ?? offset[3]).toLowerCase()
    const n = /^\d+$/.test(word) ? Number(word) : ['zero','one','two','three','four'].indexOf(word)
    possibilities.add(shift(first, Math.min(n, 4)))
  }
  const current = new Date(first).getUTCDay()
  days.forEach((pattern, day) => {
    if (pattern.test(text)) {
      const delta = (7 + day - current) % 7
      possibilities.add(shift(first, delta === 0 && /\bnext\b/i.test(text) ? 7 : delta))
    }
  })
  const absolute = absoluteDate(text, first)
  if (absolute) possibilities.add(absolute)
  if (/\bnext (?:week|month|year)\b|अगले हफ्ते|அடுத்த வாரம்/i.test(text)) possibilities.add(shift(first, 7))
  const options = (Object.keys(slots) as TimeSlot[]).filter(key => slots[key].test(text))
  const negated = rejectsTime(text)
  const date = possibilities.size === 1 ? [...possibilities][0] : undefined
  const slot = options.length === 1 ? options[0] : undefined
  const ambiguous = possibilities.size > 1 || options.length > 1 || (negated && !!(date || slot))
  return { date, slot, ambiguous }
}
