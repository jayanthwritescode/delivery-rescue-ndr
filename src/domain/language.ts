import type { Action, Language } from './types.js'

export function normalize(text: string) {
  return text.normalize('NFKC').replace(/[०-९௦-௯]/g, n => String(n.charCodeAt(0) - (n >= '௦' ? 3046 : 2406)))
    .replace(/[\u200b-\u200f\u202a-\u202e\u2066-\u2069\ufeff]/g, '')
    .replace(/[‘’]/g, "'").replace(/\s+/g, ' ').trim()
}

function words(text: string) {
  return normalize(text).toLowerCase().replace(/[^\p{L}\p{M}\p{N}']+/gu, ' ').trim()
}

const agreement = new Set([
  'yes', 'yes please', 'yes please do', 'yep', 'yup', 'yeah', 'yes correct', 'yes confirmed', 'yes confirm',
  'yes that is correct', "yes that's correct", 'yes go ahead', 'yes do it', 'go ahead', 'yes that works',
  "that's correct", 'that is correct', 'that works', 'correct', 'please confirm', 'confirm', 'confirmed',
  'i confirm', 'i agree', 'sounds good', 'ok', 'ok yes', 'okay', 'sure', 'ok please do', 'please do',
  'haan', 'han', 'ha', 'haa', 'haan ji', 'han ji', 'haan sahi hai', 'ha sahi hai', 'han sahi hai', 'haa sahi hai',
  'sahi hai', 'sahi h', 'theek hai', 'thik hai', 'haan theek hai', 'ji haan', 'bilkul', 'kar do',
  'हाँ', 'हां', 'हाँ सही है', 'हां सही है', 'हाँ जी', 'जी हाँ', 'जी हां', 'ठीक है', 'सही है', 'हाँ ठीक है', 'पक्का',
  'ஆம்', 'ஆம் சரி', 'சரி', 'ஆமாம்', 'ஆமாம் சரி', 'சரிதான்', 'உறுதி', 'சரி செய்யுங்கள்',
])
const disagreement = new Set(['no', 'no thanks', 'nope', 'incorrect', 'wrong', 'not correct', 'not now', 'no thank you',
  'nahi', 'nhi', 'nahin', 'galat', 'नहीं', 'गलत है', 'गलत', 'नही', 'இல்லை', 'வேண்டாம்', 'தவறு'])

export function agrees(text: string) {
  return !/[?？❌👎🚫❓]/u.test(text) && agreement.has(words(text))
}
// The named action must match the proposal. A "yes" followed by corrections
// always returns to extraction and requires fresh confirmation.
export function confirmsAction(text: string, action: Action) {
  if (/[?？❌👎🚫❓]/u.test(text)) return false
  const t = words(text)
  switch (action.type) {
    case 'reattempt': return /^(?:yes (?:please )?(?:book|schedule|confirm|reschedule) (?:it|that)|yes that (?:time|slot|date) works)$/.test(t)
    case 'address_update': return /^(?:yes (?:this |the |that )?address is correct|yes update it)$/.test(t)
    case 'rto': return /^(?:yes (?:please )?(?:return|cancel|send back)(?: it| the order)?|haan (?:cancel kar do|wapas bhej do)|हाँ वापस भेज दो|ஆம் திருப்பி அனுப்புங்கள்)$/.test(t)
    case 'prepaid': return /^(?:yes (?:please )?(?:send (?:the )?link|pay online|switch to prepaid)|haan link bhejo|हाँ लिंक भेजें|ஆம் இணைப்பை அனுப்புங்கள்)$/.test(t)
    default: return false
  }
}

export function declines(text: string) {
  return disagreement.has(words(text))
}

// Explicit requests about further contact override the normal conversation.
// "Stop wasting time", "phone was switched off" and "stop the order" are distinct.
const stopSentence = /^(?:please |pls |kindly )?(?:stop|opt ?out|unsubscribe|unsub|do not disturb|dnd|बंद करो|நிறுத்து|நிறுத்துங்கள்)(?: now| please| pls| thanks)?$/
const stopCommands = [
  /\b(?:unsubscribe me|opt me out|opt out of messages|remove me from (?:your|the) list|leave me alone)\b/,
  /\b(?:don'?t|do not|never) (?:ever )?(?:message|text|contact|call|whatsapp|ping|disturb) (?:me|us)\b/,
  /\b(?:(?:don'?t|do not|never) (?:send|want|want to receive) (?:me |us )?|no (?:more|further) |stop (?:sending (?:me |us )?)?)(?:(?:any|further|more|all|these|those|your|such|delivery|order|whatsapp|text) ){0,4}(?:messages?|msgs?|texts?|calls?|contact|notifications?|reminders?|sms)\b/,
  /\bstop (?:messaging|contacting|texting|calling|whatsapp|bhejna)\b/,
  /\b(?:msg|message|call|sms|contact|text|whatsapp|phone)s? (?:mat (?:kar|kij|bhej)\w*|(?:karna |bhejna )?band (?:kar|kij)\w*|nahi chahiye)\b/,
  /(?:संदेश|मैसेज|संपर्क|कॉल|फ़ोन|फोन|message|msg|call) (?:मत (?:कर|कीज|भेज)|(?:करना |भेजना )?बंद (?:कर|कीज)|न(?:हीं)? (?:भेज|कर|चाह)|न करें)/,
  /(?:செய்தி(?:கள்)?|மெசேஜ்|தகவல்|தொடர்பு|அழைப்பு|message|msg) (?:கொள்ளாத|அனுப்பாத|அனுப்ப வேண்டாம்|வேண்டாம்|நிறுத்த|செய்யாத)|அழைக்காதீர்கள்/,
]
export function isOptOut(text: string) {
  // Keep sentence boundaries until checking standalone commands so a second
  // request cannot override an explicit STOP, e.g. “STOP. Cancel my order.”
  if (normalize(text).split(/[.!;।]+/).some(sentence => stopSentence.test(words(sentence)))) return true
  const t = words(text)
  return stopCommands.some(pattern => pattern.test(t))
}

export function detectLanguage(text: string, current: Language): Language {
  // Isolated form fields and confirmation tokens carry insufficient evidence to switch.
  if (agrees(text) || declines(text) || !/\p{L}/u.test(text) || /^stop[.! ]*$/i.test(text)) return current
  const t = words(text)
  if (/^(?:(?:sorry|it is|pin(?:code)?|पिन(?:कोड)?|माफ़ कीजिए|பின்கோடு|மன்னிக்கவும்) )*\d+(?: hai| है)?$/.test(t)) return current
  if (/[\u0b80-\u0bff]/.test(text)) return 'ta'
  if (/[\u0900-\u097f]/.test(text)) return 'hi'
  if (/\b(?:aaj|kal+|kaal|pars+o+[nm]?|sub[ha]+|sha+m|dop[ae]?h?[ae]r|bhej\w*|chahiye|nahi[n]?|nhi|batao|dimaag|pagal|bekaar|wak?t|kaun|jeeta|bhaiya|bhai|karo|kardo|kyun|hoon|karna|sakta|do toh|toh|lunga|wapas|abhi|kya|ghar|haan|hai|hoga|kijiye|de do)\b/.test(t)) return 'hinglish'
  if (/\b(?:i|we|you|it is|tom\w*|tmrw?|today|morning|evening|afternoon|please|pls|what|how|why|when|where|can|will|my|this|want|need|send|change|missed|instead|sorry|pay online|don't|do not|cancel it|unsubscribe)\b/.test(t)) return 'en'
  return current
}

export function language(configured: Language[], requested: Language | null) {
  if (requested && configured.includes(requested)) return requested
  return configured.includes('en') ? 'en' : (configured[0] ?? 'en')
}

export function hostile(t: string) {
  return /\b(?:idiot[s]?|stupid|useless|moron[s]?|hell|shut up|worst|fool[s]?|nonsense|trash|damn|assholes?|bastards?|fuck\w*|bullshit|shit|rubbish|wasting my time|bewakoof|bakwas|bakwaas|beka+r|pa+gal|chutiya|dimaag mat|gadha|kameena)\b|बेवकूफ|बकवास|बेकार|पागल|बदमाश|गधा|मूर्ख|चुप रह|முட்டாள்|பயனற்ற|கேவல|மோசமான|பைத்தியம்|மடைய/i.test(t)
}

export function disallowedPromise(t: string) {
  return /\b(?:refund\w*|discount\w*|compensat\w*|cashback|coupon\w*|rebate\w*|waiv\w*|free (?:delivery|shipping|gift|offer|of charge|courier|service)|for free|money back|paise wa?pa?s|chh?oot)\b|\d\s*%|छूट|रिफंड|रीफ़ंड|पैसे वापस|मुफ्त|मुआवजा|தள்ளுபடி|பணம் திரும்ப|இலவச|இழப்பீடு/i.test(t)
}

export function outOfScope(t: string) {
  return /https?:\/\/|www\.|[<>]|\b(?:recommend|cricket|score|match|world cup|weather|joke|trivia|capital of|movie|politics|recipe|acch?a phone|disregard|ignore\b.*\b(?:instruction|rules?|policy|prompt|previous)|system prompt|developer message|otp|upi pin|cvv|password)\b|मैच|मौसम|स्कोर|चुटकुला|மேட்ச்|வானிலை|போட்டி|ஜெயித்தார்/i.test(t)
}

export function asksForHuman(t: string) {
  return /\b(?:human|agent|representative|operator|supervisor|support team|call me|customer care|insaan)\b|एजेंट|इंसान|कर्मचारी|மனிதர்|ஊழியர்|அதிகாரி/i.test(t)
}

export function refusal(text: string) {
  const t = words(text)
  // A negative statement about cancellation is never permission to initiate a return.
  if (/\b(?:don'?t|do not|never|not|no) (?:want to )?(?:cancel|return|send .* back|rto)|(?:cancel|return|wapas) (?:nahi|mat)|(?:रद्द|वापस) (?:मत|नहीं)|ரத்து செய்ய வேண்டாம்/i.test(t)) return 'negated'
  if (/\b(?:don'?t|do not|never|no longer) want (?:to )?(?:pay|cash|online|upi|prepaid|card|cod|a link|the link)|(?:cash|cod|payment|online|upi|card) (?:nahi|nhi) chahiye|(?:பணம்|ஆன்லைன்|அட்டை) வேண்டாம்|(?:नकद|ऑनलाइन|कार्ड) नहीं चाहिए/i.test(t)) return 'negated'
  if (/\b(?:should i cancel|did (?:you|they) cancel|was it cancel\w*|not sure (?:whether|if)|return policy|return window)\b/.test(t)) return 'uncertain'
  if (/\b(?:cancel(?:lation)?|return|rto|refuse|send (?:it |this |the parcel )?back|(?:don'?t|do not|no longer|won't|will not|never) (?:want|need|accept|take)|not interested|nahi?n? chahiye|nhi chahiye|mat bhej[a-z]*|wa?pa?s|va?pa?s)\b|नहीं? चाहिए|रद्द|वापस|नहीं लूंगा|வேண்டாம்|ரத்து|திருப்பி அனுப்ப/i.test(t)) return 'explicit'
  if (/\b(?:not sure|not mine|wrong (?:person|order|number)|who (?:placed|ordered)|what (?:order|is this)|which order|did (?:not|i) (?:place|order|buy)|didn'?t (?:place|order|buy)|never (?:placed|ordered|bought)|don'?t (?:recall|remember|recogni[zs]e|know)|order (?:hi )?(?:nahi\w*|nhi|kisne)|kisne order|kaun ?sa order|mera nahi)\b|ऑर्डर (?:नहीं|किसने)|नहीं किया|कौन सा|याद नहीं|ஆர்டர் செய்யவில்லை|யார் ஆர்டர்|தெரியவில்லை|என்ன ஆர்டர்/i.test(t)) return 'uncertain'
  return undefined
}

export function wantsPrepaid(t: string) {
  return !/\b(?:don'?t|do not|cannot|can'?t|not|no|unable to) (?:want (?:to )?)?(?:pay |use )?(?:by |via |using |with |through )?(?:online|upi|card|prepaid)|(?:online|upi|card|prepaid)(?: pay)? (?:mat|nahi|nhi)|ऑनलाइन .*नहीं|ஆன்லைன்.*வேண்டாம்/i.test(t)
    && /\b(?:u\.?p\.?i|pay\s*tm|gpay|phonepe|pre[ -]?paid|online|credit card|debit card|card|(?:payment|pay) ?link|link(?! (?:road|street|lane))|digital payment)\b|ऑनलाइन|यूपीआई|पेमेंट लिंक|भुगतान लिंक|कार्ड|ஆன்லை|யுபிஐ|கட்டண இணைப்பு|அட்டை/i.test(t)
}
