import type { Address } from './types.js'

const pinWord = /\b(?:pin(?:\s*code)?|postal code|zip(?: code)?)\b|पिन\s*(?:कोड)?|பின்கோடு|அஞ்சல் குறியீடு/i
const markWord = /\b(?:land\s*mark|near(?:by)?|beside|next to|opposite|opp\.?)\b|लैंडमार्क|नज़दीक|அடையாளம்/i
const markAfter = /\bke pa+s\b|के पास|அருகில்|பக்கத்தில்/i
const house = /(?:^|[\s,#])(?:[a-z]{0,3}[-/]?)?\d{1,4}(?:-?[a-z]|[/-]\d{1,4}[a-z]?)?(?=$|[\s,])/i
const street = /\b(?:address|house|home|door|apt|apartments?|building|flat|floor|room|villa|sector|road|rd|street|society|towers?|block|nagar|colony|lane|ghar|gali|pata)\b|पता|मकान|गली|घर|फ्लैट|முகவரி|வீடு/i
const label = /^(?:(?:the |my |new |correct |updated |full |delivery |shipping )*address(?: line ?1)?|naya pata|पता|मेरा पता|முகவரி|(?:it|this)['’]?s|(?:it|this) is|actually|sorry|(?:yes|no)\b|i moved to|please (?:use|change (?:it )?to)|change (?:it )?to|make it)\s*(?:is\b|hai\b|है)?[\s:,.=-]*/i
const ignored = /^(?:sorry|माफ़? कीजिए|மன்னிக்கவும்|actually|please|hai|है|हैं|yes|haan|ok|correct|new|wrong|galat hai|updated|change|mera|my|the|it|number|corrected|instead|use|code|postal|is|now|sorry it is|it is|its|it's|not|गलत है)$/i

function tidy(s: string) {
  return s.replace(/^[\s,;:|=.।-]+|[\s,;:|=.।-]+$/g, '').replace(/\s*,\s*/g, ', ').trim()
}

function lineText(s: string) {
  const parts = s.replace(/\b(no|st|rd|apt)\./gi, '$1').split(/[।!?]|\.(?=\s|$)/).map(tidy).filter(Boolean)
  // A sentence about a failed attempt should never be part of the street line.
  const start = parts.findIndex(p => house.test(p))
  let line = parts.slice(start === -1 ? -1 : start).join(', ')
  for (let i = 0; i < 3; i++) line = tidy(line.replace(label, ''))
  return ignored.test(line) ? '' : line
}

export function addressRelated(t: string) {
  return pinWord.test(t) || markWord.test(t) || markAfter.test(t) || street.test(t)
    || /\b\d{5,7}\b/.test(t) || /(?:^|\s)[a-z]{1,3}-\d{1,4}\b/i.test(t)
}

export function validLine(s: string | undefined) {
  if (!s || s.length > 200 || !house.test(s)) return false
  // Sector numbers, PINs and blocks alone cannot identify a house.
  return !/^(?:sector|block|plot area|ward|phase)\s*[-#]?\s*\d+\b/i.test(s) && /\p{L}/u.test(s)
}

export function completeAddress(fields: Partial<Address>): fields is Address {
  return validLine(fields.line1) && !!fields.landmark && !!fields.city && /^[1-9]\d{5}$/.test(fields.pincode ?? '')
}

function takePin(t: string, fields: Partial<Address>) {
  const rest = tidy(t.replace(/\b(\d{3}) (\d{3})\b/g, '$1$2'))
  const label = pinWord.exec(rest)
  const labeled = label && rest.slice(label.index + label[0].length).match(/^[\s:#=-]*(?:is|to|hai|है)?\s*(\d+)(?![a-z0-9])/i)
  if (label && labeled) {
    fields.pincode = labeled[1]
    return { rest: rest.slice(0, label.index) + rest.slice(label.index + label[0].length + labeled[0].length), pinSupplied: true }
  }
  const numeric = [...rest.matchAll(/\b\d{5,}\b/g)].at(-1)
  if (numeric || (validLine(fields.line1) && /^\d{1,4}$/.test(rest))) {
    fields.pincode = numeric?.[0] ?? rest
    return { rest: rest.replace(fields.pincode, '').replace(pinWord, ''), pinSupplied: true }
  }
  if (label) delete fields.pincode
  return { rest: rest.replace(pinWord, ''), pinSupplied: false }
}

function takeCity(s: string, fields: Partial<Address>) {
  // Only accept a city label at a field boundary. "near City Library" is a landmark.
  const city = s.match(/(?:^|[,;]\s*)(?:city|शहर|நகரம்)(?:\s*[:=-]\s*|\s+)(?:is )?([^,;]+)/i)
  if (city && !markAfter.test(city[1])) {
    fields.city = tidy(city[1])
    return tidy(s.replace(city[0], ''))
  }
  if (fields.city) {
    const parts = s.split(',')
    if (parts.at(-1)?.trim().toLowerCase() === fields.city.toLowerCase()) {
      return tidy(parts.slice(0, -1).join(','))
    }
  }
  return s
}

function takeLandmark(rest: string) {
  const before = markWord.exec(rest)
  const after = markAfter.exec(rest)
  if (after) {
    const part = rest.slice(0, after.index)
    const boundary = Math.max(part.lastIndexOf(','), part.lastIndexOf(';'), part.lastIndexOf('।'), part.lastIndexOf('. '))
    const landmark = tidy(part.slice(boundary + 1).replace(markWord, ''))
    return { landmark, rest: boundary === -1 ? '' : tidy(part.slice(0, boundary)) }
  }
  if (before) {
    const landmark = tidy(rest.slice(before.index + before[0].length))
      .replace(/^(?:is|hai|है|the|near)\s+/i, '')
    return { landmark, rest: tidy(rest.slice(0, before.index)) }
  }
  return { landmark: '', rest }
}

/** Merge independently supplied fields. Detect changed pins even on malformed input. */
export function extractAddress(t: string, previous: Partial<Address>, knownCity: string) {
  const fields: Partial<Address> = { city: knownCity, ...previous }
  const pin = takePin(t, fields)
  const rest = tidy(pin.rest.replace(/\s+(?:hai|है|instead|please)$/i, ''))
  const { landmark, rest: location } = takeLandmark(takeCity(rest, fields))
  if (landmark && !ignored.test(landmark)) fields.landmark = landmark
  const line = lineText(location)
  if (line && house.test(line)) {
    // Separate house number and street turns can arrive in either order.
    if (fields.line1 && !house.test(fields.line1) && !line.includes(',')) {
      fields.line1 = line + ', ' + fields.line1
    } else fields.line1 = line
  } else if (line && !pin.pinSupplied && !landmark && !t.includes('?')) {
    const needsMark = validLine(fields.line1) && !fields.landmark && line.length <= 90
    const streetLabel = street.test(line) && !/\b(?:address|change|update|wrong|incorrect|missing|incomplete|galat|badal\w*)\b|गलत|बदल|தவறு|மாற்ற/i.test(line)
    if (needsMark && (!streetLabel || fields.line1?.includes(','))) {
      fields.landmark = line
    } else if (streetLabel) {
      fields.line1 = fields.line1 && !fields.line1.includes(',') ? fields.line1 + ', ' + line : line
    }
  }
  return { fields, pinSupplied: pin.pinSupplied }
}
