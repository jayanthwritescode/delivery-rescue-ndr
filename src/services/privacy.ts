const bytes = new TextEncoder()
const hex = (data: ArrayBuffer | Uint8Array) =>
  Array.from(new Uint8Array(data), (b) => b.toString(16).padStart(2, '0')).join('')
const unhex = (s: string) => Uint8Array.from(s.match(/../g) ?? [], (x) => parseInt(x, 16))

export const opaque = () => hex(crypto.getRandomValues(new Uint8Array(32)))
export const fingerprint = async (s: string) => hex(await crypto.subtle.digest('SHA-256', bytes.encode(s)))
export function vault(secret: string) {
  if (!/^[a-f0-9]{64}$/i.test(secret)) throw new Error('Set RELAY_SECRET to 32 random bytes in hex')
  const key = crypto.subtle.importKey('raw', unhex(secret), 'AES-GCM', false, ['encrypt', 'decrypt'])
  return {
    async seal(id: string, value: string) {
      const iv = crypto.getRandomValues(new Uint8Array(12))
      const encrypted = await crypto.subtle.encrypt(
        { name: 'AES-GCM', iv, additionalData: bytes.encode(id) },
        await key,
        bytes.encode(value),
      )
      return hex(iv) + hex(encrypted)
    },
    async open(id: string, value: string) {
      const decoded = await crypto.subtle.decrypt(
        { name: 'AES-GCM', iv: unhex(value.slice(0, 24)), additionalData: bytes.encode(id) },
        await key,
        unhex(value.slice(24)),
      )
      return new TextDecoder().decode(decoded)
    },
  }
}
export const maskName = (name: string) =>
  name
    .trim()
    .split(/\s+/)
    .slice(0, 2)
    .map((x) => x[0] + '•••')
    .join(' ')
export const maskPhone = (phone: string) => '••••••••' + phone.replace(/\D/g, '').slice(-2)
export function redact(text: string) {
  return text
    .replace(/(?:authorization|api[_ -]?key|bearer)\s*[:=]?\s*(?:bearer\s+)?[^\s,]+/gi, '[private]')
    .replace(/(?:\+?\d[ -]?){9,}/g, '[phone]')
    .replace(/\b\d{6}\b/g, '[PIN]')
    .replace(/\b[a-z\d_-]{26,}\b/gi, '[private]')
}
export function preview(message: string, isAddress: boolean) {
  if (
    isAddress ||
    /\b(?:flat|house|near|apartment|road|street|lane|landmark|pincode)\b|\d{5}|के पास|அருகில்/i.test(message)
  )
    return 'Private shipment details'
  return redact(message).slice(0, 120)
}
