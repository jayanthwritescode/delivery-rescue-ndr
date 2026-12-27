/**
 * Local nearest-example intent classifier. The examples below were authored for
 * clarification prompts. No pilot turns, labels or external service are used.
 * Only prompts can be selected by this component, never a TMS operation.
 */
const examples = {
  schedule: [
    'Please reschedule the courier visit', 'Can we change the delivery time?',
    'Arrange another attempt', 'The driver can come back later', 'I missed your call',
    'Delivery dobara karwa do', 'phir se parcel bhejo', 'delivery ka time badalna hai',
    'दोबारा डिलीवरी कराएँ', 'फ़ोन नहीं उठा पाया', 'समय बदल सकता हूँ',
    'வேறு நாளில் தர முடியுமா', 'மீண்டும் அனுப்பவும்', 'நேரம் மாற்ற வேண்டும்',
  ],
  address: [
    'My shipping address needs correction', 'Update the apartment number', 'The location is incorrect',
    'Fix my postal code', 'Correct my building details', 'ghar ka pata badalna hai', 'naya address dena hai',
    'पता बदलना है', 'मकान नंबर सुधारना है', 'पिन कोड में गलती है',
    'வீட்டு முகவரியை மாற்ற வேண்டும்', 'அஞ்சல் குறியீடு தவறு',
  ],
  payment: [
    'How else can I pay', 'I am out of cash', 'Can I change payment method', 'I need a different way to pay',
    'paisa nahi hai', 'cash ki dikkat hai', 'payment kaise kare', 'नकदी कम है', 'पैसे नहीं हैं',
    'भुगतान कैसे करूँ', 'பணம் செலுத்துவது எப்படி', 'கையில் காசு இல்லை',
  ],
  refusal: [
    'I am confused about this package', 'This parcel belongs to somebody else', 'Whose purchase is this',
    'is this meant for someone else', 'ye kiska parcel hai', 'yaad nahi aa raha', 'ये किसका सामान है',
    'मेरा पार्सल नहीं है', 'இது யாருடைய பொருள்', 'எனக்கு நினைவில் இல்லை',
  ],
}
type Intent = keyof typeof examples

function features(text: string) {
  const out = new Set<string>()
  for (const word of text.toLowerCase().split(/[^\p{L}\p{M}]+/u)) {
    if (word.length < 2) continue
    const padded = '^' + word + '$'
    for (let i = 2; i < padded.length; i++) out.add(padded.slice(i - 2, i + 1))
  }
  return out
}

const index = (Object.keys(examples) as Intent[]).map(intent => ({
  intent, vectors: examples[intent].map(features),
}))

function cosine(a: Set<string>, b: Set<string>) {
  if (!a.size || !b.size) return 0
  let shared = 0
  for (const ngram of b) if (a.has(ngram)) shared++
  return shared / Math.sqrt(a.size * b.size)
}

// Abstain below 0.50 cosine similarity or within 0.10 of a competing intent.
export function suggestIntent(text: string): Intent | undefined {
  const query = features(text)
  const top = index.map(({intent, vectors}) => ({
    intent, score: Math.max(...vectors.map(v => cosine(query, v))),
  })).sort((a, b) => b.score - a.score)
  const [best, next] = top
  if (best.score >= 0.50 && best.score - next.score >= 0.10) return best.intent
}
