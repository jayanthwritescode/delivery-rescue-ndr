# Relay submission

## Three lines to paste

```text
Relay lets customers reschedule missed deliveries or fix addresses over chat in English, Hindi, Hinglish or Tamil.
I built it with React, TypeScript and local NLP, using idempotency keys to prevent duplicate bookings in Dellivery’s TMS.
Next, I’d use courier scans to compare delivery and return rates for a WhatsApp pilot and the existing phone service.
```

## Links and access

- [Live operations console](https://relay-delivery-ndr.vercel.app)
- [Public repository](https://github.com/jayanthwritescode/delivery-rescue-ndr)
- [API health and backend revision](https://relay-delivery-ndr.vercel.app/api/health)
- [Discovery note](discovery.md), [benchmark](evaluation.md) and [interview walkthrough](walkthrough.md)

No login is required. Use **Shipments → Test shipment → Create shipment** to open a fresh sandbox report. Choose **Open customer chat** to generate the customer view in a second tab. Use synthetic details only. The dashboard displays the shared demo tenant. The evaluator brings an independent key and AWB.

Send JSON POST requests to these routes. Replace `{id}` with the `conversation_id` returned by the first request. The [README](../README.md#judge-api) includes example bodies.

- `https://relay-delivery-ndr.vercel.app/api/eval/conversations`
- `https://relay-delivery-ndr.vercel.app/api/eval/conversations/{id}/messages`

## What the pilot demonstrates

A single TypeScript service polls the real sandbox, stores each NDR and web conversation, interprets replies locally and records consent before writing. A persisted operation key lets the TMS deduplicate retries. Operators see the same conversation, action state and timeline. Confirmed recovery actions are leading indicators. Delivery and RTO changes require follow-up scans.

- [x] M1 · Client discovery with observed data, risks and four-week targets
- [x] M2 · Live open feed, all 40 initial pages, shared quota, bounded retries and cursor recovery
- [x] M3 · Four language modes, explicit confirmation, correction handling, one reminder and escalation
- [x] M4 · Five live write paths, operation ledger, timeline and uncertain-result verification
- [x] M5 · Search, filters, chat, manual takeover, handback, analytics and brand settings
- [x] M6 · STOP suppression, masked identifiers, sealed evaluator credentials and financial safety rules
- [x] G1 · Reproducible 300-case benchmark and configurable cost per recovery proxy
- [x] G2 · Brand-specific language, tone, action and reminder controls
- [x] Native Devanagari and Tamil responses, local fonts and live pincode serviceability
- [x] Public HTTPS evaluator routes with a second tenant and verified cross-tenant isolation
- [x] Persistent D1 deployment and tested SQLite container path

## Evidence and limits

All 300 supplied action labels and 300 structured outcomes matched in the reproducible benchmark. This is a supplied-sample score. The independent live smoke suite confirmed one shipment timeline mutation per scenario for scheduling, address change, prepaid, opt-out and return. Browser checks also covered an actual booking, repeated confirmation, desk metrics and human intervention. The client’s business targets remain unmeasured.

The web channel has no external messaging receipts. The demo has no production user accounts. The sandbox’s open feed can omit external opt-out state. A real launch needs identity, consent synchronization, retention rules, stronger scheduling guarantees and downstream delivery tracking. Local NLP can miss novel expressions. Vercel deploys the web app from GitHub. The API runs on a separately deployed Worker backed by D1.
