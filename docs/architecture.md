# Relay engineering guide

Relay runs one TypeScript application. A React inbox and customer chat share the Hono API with the evaluator. Node uses a SQLite file, while the public Worker uses D1. Both apply the same ordered SQL migrations and use the same domain engine, transport and ledger.

## From failure to conversation

1. `Ingestion.step` claims the demo tenant’s next page for up to 100 seconds. The first request uses the open feed, page 1 and 50 items. Each following request uses the server’s next page. A null cursor ends the pass. A failed page keeps its cursor and becomes eligible again after 30 seconds.
2. The service filters known NDR identities, loads brand settings, generates the opening and inserts eligible conversations in a batch. A database constraint on tenant and NDR handles a repeated page, concurrent ingestion or the same event arriving twice. The checkpoint advances only after inserts commit. This tolerates replay after a crash. Pages can shift when shipments close, so later scans start at the beginning.
3. Scheduled polling is the source of truth. There is no webhook dependency. The console can request a sync. Dashboard reads query persisted summaries, return a bounded list and never pull the whole feed from Dellivery.
4. Each opening is posted into the customer's web conversation. The timeline distinguishes report receipt, opening generation, web posting and reply. There are no carrier, WhatsApp or read receipts. Browser tabs poll while visible and refresh on focus.

## One turn

`Desk.turn` loads the versioned conversation. It checks suppression and any provided request ID, records a customer turn and cancels the timer. Human ownership pauses automatic replies. STOP remains active during takeover and while waiting on an operation.

The engine starts from the reported reason, adapts to the customer’s actual request and keeps a language and draft between turns. English, Roman-script Hinglish, Devanagari Hindi and Tamil templates cover openings, validation, clarification, reminders, handoff and outcomes. Isolated acknowledgements and numeric fragments generally preserve language. The local classifier compares binary character trigram sets against independently authored examples using cosine similarity. A minimum 0.50 score and 0.10 lead permit a suggested clarification. Script and phrase recognition, entity extraction, business rules and explicit consent determine a write. There is no external model call.

```mermaid
stateDiagram-v2
    [*] --> Collecting: report and web outreach
    Collecting --> Collecting: missing or invalid fields
    Collecting --> Confirmation: complete validated proposal
    Confirmation --> Collecting: decline or incomplete correction
    Confirmation --> Confirmation: revised valid proposal
    Confirmation --> Pending: explicit current consent
    Pending --> Resolved: TMS success
    Pending --> Desk: failed or uncertain
    Collecting --> Desk: unanswered after one reminder
    Collecting --> Closed: abuse
    Desk --> Collecting: operator hands back
    Resolved --> Collecting: new request
```

The diagram groups the address, payment and schedule collection phases. A confirmed return has a dedicated terminal phase. Opt-out takes precedence in every phase. Ownership is an independent field. Taking over clears an unconfirmed proposal, preserves conversation history and extracted context, and cancels reminders. Returning control never authorizes a write. A human can reply in the web channel, with guards against sensitive requests, payment links and financial promises.

Dates use Asia/Kolkata calendar days. The allowed window is today through day three, excluding Sundays. An invalid date requires a new choice. The agent requires a named slot and repeats date validation before dispatch. Address drafts preserve existing fields, require a house or building identifier, landmark, city and six-digit PIN, and check a syntactically valid PIN with Dellivery. Failure to verify leaves it unconfirmed. Only the TMS sends payment links. An address change has no implicit reschedule.

## What prevents another courier run

| Point of failure | Durable behavior |
| --- | --- |
| Two confirmations race | A conditional conversation update checks its original version. A fresh random version marks the winner. Only that marker can insert the operation in the same SQL batch. A delayed affirmative cannot transfer to a newer proposal. |
| Process exits after confirmation | The database already has the exact action, payload, logical revision and key. Recovery claims pending work after five seconds. |
| Process exits during the POST | A worker may reclaim an in-flight row after 180 seconds. It checks the shipment before replay. A new claim token prevents the old worker from recording a late result over the new one. |
| TMS accepts the action but loses the response | Each replay uses the persisted payload and the same idempotency key. A matching shipment state and matching event can confirm the requested result. |
| No authoritative answer | The operation stays uncertain, the customer gets a verification message, and the desk takes responsibility. **Verify with TMS** performs a read-only check. It never rebooks a courier. |

The key is a SHA-256 digest of the tenant identity, AWB, NDR ID and logical revision. A unique database constraint also protects tenant, conversation and revision. The claim and final state changes are conditional SQL writes. No transaction spans an HTTP request. Local batches use `BEGIN IMMEDIATE` and rollback on failure. Hosted batches use D1’s transaction semantics.

A previously completed action requires a fresh proposal and confirmation to change. Relay compares a new proposal with the most recent successful action of that type for the NDR. Replaying the same full exchange produces no extra write. An intervening confirmed change allows the customer to select the original value again. The transport checks the active claim, customer suppression and schedule again after waiting for quota. A STOP cannot recall a request already accepted by Dellivery. The sandbox returns state and event names without the idempotency key. A matching read establishes the desired state but does not prove who made the change. The external single-mutation guarantee depends on the server honoring the key across retries and retaining it long enough.

## Retry budget and scheduling

A shared SQL conditional insert reserves each HTTP attempt for a hashed API key. Thirty slots expire individually after 60 seconds. Background feed requests stop at 20 occupied slots, preserving ten for interactive work. A 429 records a shared cooldown using Retry-After. The client bounds each fetch to six seconds, quota waits to a 65-second budget per transport call and idempotent attempts to three with exponential backoff and jitter. A persistent ambiguous failure permits reconciliation and one bounded replay cycle. Permanent HTTP errors stop transport retries. A permanent replay error following an ambiguous request still needs a read.

Reminder deadlines are durable. A worker selects up to 40 due conversations and commits version-checked changes. One unanswered opening gets one reminder, then a desk escalation if the second deadline arrives with no reply. Duplicated timers, operator takeover or a reply cannot make the same due transition twice. The default delays are 30 and 60 minutes. Settings determine new deadlines as they are created. Changing settings does not rewrite previously scheduled deadlines. The scheduler and timing limitations are described in [deployment](deployment.md).

## Privacy and boundaries

- The dashboard is a shared **synthetic sandbox**. Never enter real customer information. Ops endpoints select only its configured tenant. The public evaluator accepts a key and AWB, performs a filtered lookup and checks the shipment opt-out flag. It uses a separate tenant namespace even for a matching AWB. No evaluator key, transcript or operation is listed in the demo.
- Conversation IDs and chat tokens are independently random 256-bit values. A chat token grants access to one demo thread. Treat it as private. The API validates bounded JSON using Zod, rejects cross-site browser posts, and limits POST volume. TMS requests use a fixed host, allowlisted paths and no redirects.
- Tenant credentials are sealed using AES-GCM with a fresh nonce and tenant identity as associated data. Keep the 32-byte server key outside SQL. Customer names and phones are masked on ingest. The original address line and PIN are discarded. User-entered chat, proposed addresses and exact operation payloads remain in SQL for state and audit. The pilot has no automated retention policy. Application logs omit request bodies, keys and raw upstream errors.
- STOP commits contact suppression before dispatch and permits at most one acknowledgement. A tenant-specific contact digest prevents later outreach. Independent synthetic fixtures share a verified dummy phone. For that configured sentinel only, suppression is scoped to the shipment. The open feed omits out-of-band opt-outs. A real rollout needs an authoritative consent import and a current suppression feed before any external outreach.

## Measurement contract

All metrics cover the demo tenant across all brands. Filtering the inbox does not change these denominators.

| Measure | Definition |
| --- | --- |
| Volume, reasons, languages | One record per distinct NDR. Language is current conversation language. A shipment can have multiple reports. |
| Contact rate | Distinct AWBs with a web outbound message divided by distinct AWBs ingested. A posted opening suffices. |
| Response rate | AWBs with a customer reply divided by contacted AWBs. |
| Resolution rate | AWBs with an authoritative successful TMS action, including return and opt-out, divided by contacted AWBs. Chat closure alone does not count. |
| Rescue rate | AWBs with at least one successful booking, address correction or prepaid switch divided by contacted AWBs. Each AWB counts once. |
| Recovery actions and returns | Each successful type counts once per AWB. A later change can add another type. Return counts reflect confirmed RTO. |
| Escalation and attention | Ever escalated or taken over divided by all AWBs. Needs attention counts current flags, including outstanding human replies. |
| Median resolution | First successful operation time minus first outreach time per resolved AWB. Unresolved cases are excluded. |
| Pending and failed | Ledger rows pending, in flight or uncertain, and separately those definitively failed. |

Cost in rupees uses measured outbound messages, customer turns, distinct shipments and escalated AWBs multiplied by assumed rates. Defaults are ₹0 for the web message, ₹0 for local inference, ₹0.05 infrastructure per shipment and ₹5 per escalation. Customer turns approximate inference usage. Divide by distinct rescue proxies. No rescues means the ratio is undefined. Compare the estimate with ₹10. Potential freight avoided is a scenario of ₹150–200 per rescue **if each prevented a return**. Neither actual freight savings nor downstream delivery success can be inferred from a scheduled action.

## Pilot limits

The console aggregates lightweight SQL summaries in memory per request and pages the response. That is adequate for this 2,000-record exercise. Larger deployments would use indexed filtering, materialized counters, retention and separate operator authorization. A real rollout also needs channel receipts, human review of unfamiliar language, downstream delivery events and a managed scheduler with alerting.
