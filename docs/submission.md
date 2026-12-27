# Relay submission

## Three lines to paste

```text
Relay turns a failed delivery report into a customer conversation in English, Hinglish, Hindi or Tamil.
Customers confirm a new slot, corrected address, prepaid switch or return before Relay updates Dellivery’s TMS.
Operators can take over the chat, verify uncertain writes and track recovery actions and estimated cost.
```

## Links and access

- [Public repository](https://github.com/jayanthwritescode/delivery-rescue-ndr)
- [Live operations console](https://relay-ndr-rescue-2026.techsawyer250.chatgpt.site)
- [Deployed revision](https://relay-ndr-rescue-2026.techsawyer250.chatgpt.site/api/health)
- [Discovery note](discovery.md), [benchmark](evaluation.md) and [interview walkthrough](walkthrough.md)

No login is required. Use **Shipments → Test shipment → Create shipment** to open a fresh sandbox report. Choose **Open customer chat** to generate the customer view in a second tab. Use synthetic details only. The dashboard displays the shared demo tenant. The evaluator brings an independent key and AWB.

Send JSON POST requests to the following routes. The [README](../README.md#judge-api) includes example bodies.

- `https://relay-ndr-rescue-2026.techsawyer250.chatgpt.site/api/eval/conversations`
- `https://relay-ndr-rescue-2026.techsawyer250.chatgpt.site/api/eval/conversations/{id}/messages`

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

The web channel has no external messaging receipts. The demo has no production user accounts. The sandbox’s open feed can omit external opt-out state. A real launch needs identity, consent synchronization, retention rules, stronger scheduling guarantees and downstream delivery tracking. Local NLP can miss novel expressions. The GitHub repository and public app are separate publication targets.
