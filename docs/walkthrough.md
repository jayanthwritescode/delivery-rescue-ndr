# Relay technical walkthrough

Use the first eight minutes for the pitch, product and code. Leave the remaining seven to twelve minutes for questions. Start with one missed delivery and follow its shipment reference, or AWB, through the system.

## Thirty-second pitch

Dellivery’s desk reaches about 35% of customers by phone after a failed delivery. Relay puts a question in a web chat in the customer’s language, checks the answer and asks them to confirm the exact change. Operators can step in at any point. If Dellivery books a courier and loses the response, Relay can recover the request without inventing another booking. We track confirmed recovery actions separately from final deliveries.

## Two-minute product demo

**Prepare.** Use a sandbox test shipment. To create a disposable one against your local demo tenant after setup, run this from the repository root. It prints only the new AWB. Allow time for the next scan. The evaluator has a separate tenant and its shipments stay out of the inbox.

```sh
node --env-file=.env --import tsx --input-type=module -e '
  import { TmsClient } from "./src/integrations/tms-client.ts"
  const tms = new TmsClient(process.env.TMS_API_KEY)
  const ndr = await tms.create("CUSTOMER_NOT_REACHABLE", "en")
  console.log(ndr.awb)
'
```

1. **First 20 seconds.** In **Inbox**, point to the sandbox connection and sync progress. Use **Sync TMS** if idle. Search the prepared AWB. Read the reason, courier remark and opening message. Open **Open customer chat** in another tab.
2. **Next 30 seconds.** Send “कल सुबह” for tomorrow morning. If tomorrow is Sunday in India, send “परसों सुबह” for the following day. Show the full calendar date. Say “Actually, evening instead.” Point to the revised slot and **No write yet**. The customer can still decline.
3. **Next 30 seconds.** Send “Yes, correct”. Check **Recovery action** and **Activity timeline**. If verification is pending, show why success is withheld. Once confirmed, repeat “Yes, correct” and check for a single operation. In **Analytics**, explain the rescue proxy.
4. **Final 40 seconds.** Demonstrate **Take over**. Type “Can someone help?” in the customer tab. Reply from the desk and watch the manual response appear. Select **Return to agent**. Point out brand settings and finish with the cost assumptions. Avoid entering real customer details in this shared demo.

## Five-minute architecture walkthrough

### Minute one · Find the failed delivery

A non-delivery report (NDR) starts a conversation. The Node service runs Hono with SQLite on disk. The Workers entry point uses the same application and a D1 adapter. React polls Relay for local summaries and selected conversations. Refreshing a row does not fetch every report from Dellivery.

A lease allows one sync to claim the next page for a tenant. The adapter reads 50 open events and follows the returned cursor. The first batch is useful immediately. SQLite or D1 enforces uniqueness on tenant and NDR. A crash between importing a page and saving its cursor causes a safe replay. Page numbers can shift when other shipments close, so later full scans matter.

### Minute two · Understand one message

The customer route resolves a random chat token scoped to the demo. For evaluation, the first POST looks up the supplied AWB with the supplied key. It checks the shipment for an existing opt-out, seals the key with AES-GCM and binds the conversation to an evaluator tenant. Later turns need only the opaque conversation ID. Both paths enter `Desk.turn`.

A reply cancels the reminder. Suppression, message deduplication and operator ownership are checked before ordinary automated replies. STOP still works under human ownership. The engine returns the next state, customer text and, only when authorized, a typed action. The UI can display a proposal while there is still no write.

### Minute three · Explain the language and policy split

Show how these expressions converge on the same two-day offset and evening slot.

| Language | Customer message |
| --- | --- |
| English | Day after tomorrow evening |
| Hinglish | Parso shaam |
| Hindi | परसों शाम |
| Tamil | நாளை மறுநாள் மாலை |

Recognize the longer phrase first. Resolve it against the current day in Asia/Kolkata and check the resulting date against today through three days ahead, excluding Sundays. Repeat the date check before dispatch. A changed slot requires a fresh confirmation. A bare affirmative or pincode generally preserves the active language.

The local classifier compares character trigrams against independently written examples. A cosine score of at least 0.50 and a lead of at least 0.10 allow a suggested follow-up topic. Business rules control entities, confirmation and writes. This division lets approximate language matching help with spelling while keeping a booking auditable. Codex assisted development, testing and documentation. Runtime customer messages stay out of third-party language models.

### Minute four · Defend against duplicates

A confirmation increments the conversation’s action revision. Relay derives a stable key from tenant, AWB, NDR ID and revision. A transaction saves the conversation under its expected version and records the exact action in the operations table. A concurrent loser reloads and checks the new state. A conditional update claims dispatch. The network call happens after that commit.

Suppose the TMS schedules the courier and the response disappears. The adapter can replay the same body with the same `Idempotency-Key`. The TMS deduplicates the request. After persistent trouble, Relay reads the shipment and looks for both the requested fields and a compatible timeline event. Recovery can reclaim a pending or expired in-flight operation. An inconclusive result goes to the desk for verification.

The TMS timeline omits the key. Matching state can establish that the desired result exists, but attribution can remain uncertain if someone changed the shipment separately. The guarantee depends on the TMS honoring its idempotency contract. HTTP alone cannot provide exactly-once execution.

### Minute five · Operate during failures

Every attempt consumes a slot in a shared, rolling 30-request budget per key. Background polling stops at 20 occupied slots. Interactive reads and writes can use the remaining ten. A 429 defers that key through Retry-After. Transient transport faults and server errors back off with jitter. Ordinary validation and authorization errors end the attempt.

Reminder due times, ownership and operation status live in SQL. With default settings an unanswered conversation becomes eligible for one reminder after 30 minutes and for escalation another 60 minutes later. Actual timing depends on maintenance running. Node has a periodic loop. For the hosted scheduler and its constraints, see [deployment](deployment.md). Human takeover cancels reminders and clears a pending confirmation so the operator cannot accidentally leave an old proposal armed.

## Ten files worth opening

| File | What to show |
| --- | --- |
| [src/app.ts](../src/app.ts) | Hono routes, input validation and the evaluator boundary |
| [src/services/ingestion.ts](../src/services/ingestion.ts) | Sync lease, page checkpoint and retry scheduling |
| [src/services/orchestrator.ts](../src/services/orchestrator.ts) | One turn, operation dispatch, recovery, reminders and ownership |
| [src/domain/conversation-engine.ts](../src/domain/conversation-engine.ts) | Opening, proposal, explicit consent and authoritative outcome |
| [src/domain/language.ts](../src/domain/language.ts) | Script detection, negative intent and STOP recognition |
| [src/domain/intent.ts](../src/domain/intent.ts) | Local classifier examples and thresholds |
| [src/db/store.ts](../src/db/store.ts) | Version checks, transaction batches and tenant binding |
| [src/integrations/tms-client.ts](../src/integrations/tms-client.ts) | Validated transport, serviceability and reconciliation |
| [src/services/metrics.ts](../src/services/metrics.ts) | Actual denominators, first resolution and modelled costs |
| [src/web/chat.tsx](../src/web/chat.tsx) | Customer and operator views, ownership and message submission |

## Interview questions

1. **Why start with scheduling?** The pilot contains 757 unreachable customers and 270 future delivery requests. Together those cases represent over half the workload.
2. **Can you infer baseline RTO from the sample?** No. These records all begin with failed delivery, and the file has no final outcome cohort.
3. **Why polling?** The client reported dropped webhooks. Repeated scans can fill gaps, and the database rejects duplicate NDRs.
4. **Does every screen refresh call Dellivery?** The desk reads stored summaries. Maintenance can advance a due sync page under a lease.
5. **What if the preferred language is missing?** Start in English under the default settings and adapt to the first meaningful reply.
6. **What if the classifier is unsure?** It abstains. The deterministic engine can ask for precise details, redirect or hand off.
7. **What can the model authorize?** No external action. It can suggest a topic for a clarification question.
8. **How does a revised date work?** The engine replaces the proposal, validates the new day and needs another unambiguous affirmative.
9. **What happens at midnight?** Calendar calculations use India’s local day. A proposed day that expired before confirmation must be selected again.
10. **Can a five-digit pincode reach the TMS?** Local syntax validation rejects it. A valid-looking correction still needs a serviceability check.
11. **What if that check times out?** Keep the address unverified. Ask the customer to retry or involve an operator.
12. **Does correcting the address also book another attempt?** No. Those actions require separate requests and confirmations.
13. **Who sends the payment link?** The TMS. The observed payment state can be pending, so the agent cannot claim payment was received.
14. **How do you handle “I never ordered this”?** Clarify whether the customer recognizes the order. A return still requires explicit confirmation.
15. **Can STOP wait for the network?** Suppression is committed alongside the opt-out operation before external dispatch. The interaction allows one acknowledgement.
16. **Can a customer reply during takeover?** Yes. Incoming turns remain visible. The operator replies manually and automation stays paused.
17. **What if two confirmations arrive together?** A version check lets one save its decision. The other reloads. A unique revision constraint also protects the ledger.
18. **How do you test a lost response?** The fake transport records the mutation, throws a timeout, then deduplicates the replay. The test checks identical body and key and exactly one mutation.
19. **How do you survive a restart?** Read the persisted operation and reclaim pending work or an expired lease. Verify the shipment before replaying an interrupted dispatch.
20. **How are evaluator credentials protected?** AES-GCM seals the key with tenant identity as associated data. Keep the server secret stable and separate from the database.
21. **What do the benchmark scores establish?** They measure a replay of the supplied conversations against a simulated TMS. Hidden phrasing and real delivery success require separate evidence.
22. **How do you estimate cost?** Multiply observed outbound and inbound counts, shipment count and escalations by configurable rates. Divide the total by distinct recovery actions counted once per shipment. With no rescues the ratio is undefined.
23. **How would you prove live integration?** Run `npm run smoke -- <origin>` after evaluator setup. It creates disposable shipments, checks both HTTP contracts and verifies the external timeline and tenant isolation.

## Incident role-play

**“You scheduled a shipment for the wrong day. Explain to the Dellivery operations head what happened and what you will do.”**

> Ritu, we scheduled the wrong day. The customer may miss their parcel and the courier may make a wasted trip. I’m taking ownership of the correction. I’ll ask Fatima to take over this chat now and have dispatch check whether they can hold the run. If other bookings may be affected, we’ll pause that scheduling path while we investigate.
>
> First I’ll line up the customer’s exact words, the date and slot we showed, their confirmation and the timeline. I’ll convert the message and confirmation timestamps to IST, check how we interpreted the phrase, then compare the saved payload, revision and idempotency key with the actual TMS schedule. That will tell us whether the mistake happened during interpretation, at confirmation, during a retry or downstream. I won’t guess before we see the records.
>
> We won’t create a second booking to cover the first. We’ll verify the existing run with dispatch, confirm the intended date with the customer if contact is permitted, and coordinate a single correction with the desk. We’ll check the courier’s view before telling the customer it’s fixed.
>
> I’ll update you within 30 minutes, even if dispatch is still investigating. We’ll review similar bookings, document the root cause, add a regression test using the original language and timing, and verify the fix on a small batch. We’ll monitor mismatched dates, duplicate runs and failed reattempts by language before resuming normal volume.

## What would you measure during week one?

**Leading indicators.** For every eligible failed shipment, track time to first outreach and the proportion reached within 30 minutes. Separate web posts, confirmed channel delivery and actual replies. Measure responses and operational rescues per contacted shipment, median resolution time and the unresolved backlog. Segment by language, failure reason, brand and attempt number.

**Safety and effort.** Audit confirmed actions against customer intent, incorrect changes, duplicate courier runs and outreach after STOP. Review pincode rejections, corrected pins, handoff volume, desk minutes, API errors and latency percentiles. Replace estimated rates with observed charges where available. Explain cost above ₹10 per rescue.

**Downstream outcomes.** Join shipment references to courier scans. Measure successful deliveries among attempted reattempts and final RTO among eligible shipments with equal follow-up. Compare with a concurrent control group and show pending outcomes separately. An operational rescue is an early signal. The business case depends on final deliveries, returns and costs.

## Scope and the next five days

The pilot deliberately excludes live messaging, calls, payment collection and external inference. Browser chat demonstrates the workflow. Production requires authenticated operators, scoped roles, retention controls and a dependable source of delivery and opt-out events. Local language rules can miss unfamiliar expressions. Large backlogs can delay reminders and repeated summary scans will eventually need aggregation.

With five more days I would spend day one on operator access and retention, day two on channel receipts and consent sync, day three on scheduling and failure alerts, day four on native-speaker review and a held-out multilingual test set, and day five on courier outcome joins and a supervised comparison rollout.
