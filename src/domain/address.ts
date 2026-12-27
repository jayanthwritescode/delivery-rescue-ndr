import type { Address } from './types.js'

const pinWord = /\b(?:pin(?:\s*code)?|postal code|zip(?: code)?)\b|पिन\s*(?:कोड)?|பின்கோடு|அஞ்சல் குறியீடு/i
const markWord = /\b(?:land\s*mark|near(?:by)?|beside|next to|opposite|opp\.?)\b|लैंडमार्क|नज़दीक|அடையாளம்/i
const markAfter = /\bke pa+s\b|के पास|அருகில்|பக்கத்தில்/i
const house = /(?:^|[\s,])(?:[a-z]{0,3}[-/]?)?\d{1,4}(?:[a-z]|[/-]\d{1,4}[a-z]?)?(?=$|[\s,])/i
const street = /\b(?:address|house|home|door|apt|apartment|building|flat|floor|room|villa|sector|road|rd|street|society|towers?|block|nagar|colony|lane|ghar|gali|pata)\b|पता|मकान|गली|घर|फ्लैट|முகவரி|வீடு/i
const label = /^(?:(?:the |my |new |correct |updated |full |delivery |shipping )*address(?: line ?1)?|naya pata|पता|मेरा पता|முகவரி|(?:it|this)['’]?s|(?:it|this) is|actually|sorry|please (?:use|change (?:it )?to)|change (?:it )?to|make it)\s*(?:is\b|hai\b|है)?[\s:,.=-]*/i
const ignored = /^(?:sorry|माफ़? कीजिए|மன்னிக்கவும்|actually|please|hai|है|हैं|yes|haan|ok|correct|new|wrong|galat hai|updated|change|mera|my|the|it|number|corrected|instead|use|code|postal|is|now|sorry it is|it is|its|it's|not|गलत है)$/i

function tidy(s: string) {
  return s.replace(/^[\s,;:|=.।-]+|[\s,;:|=.।-]+$/g, '').replace(/\s*,\s*/g, ', ').trim()
}

function lineText(s: string) {
  const parts = s.split(/[।!?]|\.(?=\s|$)/).map(tidy).filter(Boolean)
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
  return !!s && house.test(s) && s.length <= 200
}

export function completeAddress(fields: Partial<Address>): fields is Address {
  return validLine(fields.line1) && !!fields.landmark && !!fields.city && /^[1-9]\d{5}$/.test(fields.pincode ?? '')
}

/** Merge independently supplied fields. Detect changed pins even on malformed input. */
export function extractAddress(t: string, previous: Partial<Address>, knownCity: string) {
  const fields: Partial<Address> = { city: knownCity, ...previous }
  let rest = tidy(t)
  const explicitPin = pinWord.exec(rest)
  const pinCandidates = [...rest.matchAll(/\b\d{5,}\b/g)]
  const pin = pinCandidates.at(-1)
  let pinSupplied = false
  const labeled = explicitPin && rest.slice(explicitPin.index + explicitPin[0].length).match(/^[\s:#=-]*(?:is|hai|है)?\s*(\d+)/i)
  if (explicitPin && labeled) {
    fields.pincode = labeled[1]
    rest = rest.slice(0, explicitPin.index) + rest.slice(explicitPin.index + explicitPin[0].length + labeled[0].length)
    pinSupplied = true
  } else if (pin) {
    fields.pincode = pin[0]
    rest = rest.replace(pin[0], '').replace(pinWord, '')
    pinSupplied = true
  } else if (explicitPin) {
    rest = rest.replace(pinWord, '')
    delete fields.pincode
  }
  rest = tidy(rest.replace(/\s+(?:hai|है|instead|please)$/i, ''))
  const city = rest.match(/(?:^|,\s*|\s+)(?:city|शहर|நகரம்)\s*[:=-]?\s*(?:is )?([^,]+)/i)
  if (city) {
    fields.city = tidy(city[1])
    rest = tidy(rest.replace(city[0], ''))
  } else if (fields.city) {
    const parts = rest.split(',')
    if (parts.at(-1)?.trim().toLowerCase() === fields.city.toLowerCase()) {
      rest = tidy(parts.slice(0, -1).join(','))
    }
  }
  const before = markWord.exec(rest)
  const after = markAfter.exec(rest)
  let landmark = ''
  if (after) {
    const part = rest.slice(0, after.index)
    const boundary = Math.max(part.lastIndexOf(','), part.lastIndexOf(';'), part.lastIndexOf('।'), part.lastIndexOf('. '))
    landmark = tidy(part.slice(boundary + 1).replace(markWord, ''))
    rest = boundary === -1 ? '' : tidy(part.slice(0, boundary))
  } else if (before) {
    landmark = tidy(rest.slice(before.index + before[0].length))
      .replace(/^(?:is|hai|है|the|near)\s+/i, '')
    rest = tidy(rest.slice(0, before.index))
  }
  if (landmark && !ignored.test(landmark)) fields.landmark = landmark
  const line = lineText(rest)
  if (line && house.test(line)) {
    // Separate house number and street turns can arrive in either order.
    if (fields.line1 && !house.test(fields.line1) && !line.includes(',')) {
      fields.line1 = line + ', ' + fields.line1
    } else fields.line1 = line
  } else if (line && !pinSupplied && !landmark && !city) {
    if (validLine(fields.line1) && fields.line1?.includes(',') && !fields.landmark && !/[?]/.test(t) && line.length <= 90) {
      fields.landmark = line
    } else if (street.test(line) && !/\b(?:wrong|incorrect|missing|incomplete|galat)\b|गलत|தவறு/i.test(line)) {
      fields.line1 = fields.line1 && !fields.line1.includes(',') ? fields.line1 + ', ' + line : line
    } else if (validLine(fields.line1) && !fields.landmark && !/[?]/.test(t) && line.length <= 90) {
      fields.landmark = line
    }
  }
  return { fields, pinSupplied }
}
