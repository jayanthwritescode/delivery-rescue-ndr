# Relay · Dellivery NDR Rescue

[Open the live recovery desk](https://relay-ndr-rescue-2026.techsawyer250.chatgpt.site) · [GitHub](https://github.com/jayanthwritescode/delivery-rescue-ndr) · [Technical walkthrough](docs/walkthrough.md) · [Submission notes](docs/submission.md)

Relay helps Dellivery’s operations desk recover failed cash-on-delivery shipments. After a non-delivery report (NDR), a customer can choose another slot, correct an address, switch to prepaid or confirm a return in a multilingual web chat. The desk can intervene before or after a response. A successful booking is a recovery action. Actual delivery still needs a courier scan.

**India AI Open 2026 · Round 2 · Forward Deployed Engineer Build**

![Relay inbox showing a sandbox courier booking, masked customer details and the confirmed TMS action](docs/screens/desk.png)

## Try it in two tabs

1. Open the [sandbox desk](https://relay-ndr-rescue-2026.techsawyer250.chatgpt.site/#shipments), select **Test shipment**, choose **Customer unreachable** and **English**, then **Create shipment**. No login is required. This is a shared sandbox. Use fictitious details only.
2. Select **Open customer chat**. Try “कल शाम” for tomorrow evening or “நாளை மறுநாள் காலை” for the morning after tomorrow. A Sunday request gets alternative dates. Check the proposed calendar day.
3. Change the slot or confirm it. Check the **Recovery action** and **Activity timeline** in the desk. Repeat “Yes” and check that only one booking exists.
4. Select **Take over**, send a manual response, then **Return to agent**. See **Analytics** for denominators and estimated cost. **Settings** controls each brand’s tone, languages, actions and reminder timing.

[Customer confirmation on mobile](docs/screens/customer.png) · [Cost and recovery analytics](docs/screens/analytics.png). Screenshots show a controlled test against the live sandbox. Counts change with real usage.

## Why this workflow

The client reports 35% manual contact and a 31% RTO rate on pilot brands. The goal is contact within 30 minutes and fewer returns. Of the 2,000 supplied reports, 1,027 relate to missed contact or later delivery and 462 to address problems. The agent starts with the right question and accepts another solution if the customer changes their mind. See [discovery](docs/discovery.md) for scope, targets and a comparison plan.

```mermaid
flowchart LR
  T[Dellivery sandbox] -->|Paginated NDR feed| I[Leased ingestion]
  I --> S[(D1 or SQLite)]
  C[Customer web chat] --> H[Hono API]
  E[Evaluator] --> H
  O[React operations desk] <--> H
  H <--> D[Conversation and consent policy]
  D <--> S
  D -->|Check PIN| T
  D -->|Confirmed action or STOP| L[Durable operation ledger]
  L <--> S
  L -->|Stable key and payload| T
  T -->|Status and timeline| L
```

- English, Hinglish, Hindi and Tamil work without an external AI key. Local script detection, a small character-trigram classifier, deterministic extraction and a state machine share one production path.
- Schedules use India’s calendar, today through three days ahead, excluding Sundays. Addresses require a serviceable six-digit PIN and a landmark. The TMS sends its own payment links.
- STOP immediately suppresses further contact. There is one transactional acknowledgement. Silence gets one reminder, then a handoff. Human ownership suspends the agent.
- A SQL transaction stores the proposal revision and stable idempotency key before transport. Conditional claims, same-key retries, shipment checks and a read-only verification control handle dropped responses. [Architecture and metrics](docs/architecture.md) explains the guarantees and limits.

## Run locally

Use Node.js 24 and npm. No managed database or paid model is required.

```sh
git clone https://github.com/jayanthwritescode/delivery-rescue-ndr.git
cd delivery-rescue-ndr
npm ci
npm run setup
npm run setup -- --evaluator
npm run pilot
npm run build
npm start
```

Open [http://127.0.0.1:3000](http://127.0.0.1:3000). SQLite migrations run on startup and the service begins polling. `npm run dev` builds the frontend and watches the server. For client hot reload, also run `npm run web`. The pilot download uses curl and unzip and stays under ignored `.local/pilot/`. The running application ingests the real sandbox, independently of the sample files.

Setup creates a tenant with the [official sandbox API](https://d2fx6o52qv8n2b.cloudfront.net/) and writes missing values to a private `.env`. The optional evaluator setup provisions an independent smoke-test tenant and detects the shared synthetic phone. Preserve the generated secret. Never commit the environment file.

| Configuration | Meaning |
| --- | --- |
| `TMS_API_KEY` | Server-only demo sandbox key |
| `RELAY_SECRET` | Stable 32-byte hex secret for credential encryption and tenant binding |
| `ENABLE_EVAL=true` | Enable both evaluation routes |
| `DATABASE_PATH`, `PORT` | Default to `.local/relay.sqlite` and 3000 on Node |
| `POLL_MINUTES` | Default 15 between full scans |
| `COST_OUTBOUND`, `COST_INFERENCE`, `COST_INFRA`, `COST_HUMAN` | INR assumptions for web messages, local inference, hosting and escalation |

See [.env.example](.env.example) and [deployment](docs/deployment.md) for all settings, persistent Docker storage, hosted D1, scheduled work and rollback.

## Verify

```sh
npm run lint
npm run typecheck
npm test
npm run eval
npm run build
# Use installed Google Chrome or run npx playwright install chromium
npm run ui-check
# With the local app running and the separate evaluator tenant configured
npm run smoke -- http://127.0.0.1:3000
```

The browser regression uses an isolated SQLite database and a simulated TMS. The live smoke suite creates disposable shipments and verifies TMS events for reattempt, address, prepaid, STOP and return. It checks tenant separation, serviceability rejection and repeated consent. Run it only against an installation you trust with the evaluator key.

**Supplied benchmark** · 300 of 300 action labels and 300 of 300 exact structured outcomes. The run covered 97 schedules, 55 addresses, 11 invalid PIN corrections, 15 opt-outs and 21 silent customers. Zero duplicate or incorrect writes were observed in this benchmark. The 300 cases run offline against the real orchestrator, a fixed IST clock and cached serviceability results. The examples guided development and include repeated templates. These figures do not measure unseen accuracy, deliveries or RTO reduction. [Report](docs/evaluation.md) · [JSON](reports/eval-summary.json)

## Judge API

Both endpoints accept JSON without a browser session. Use the AWB and key from the **same** sandbox tenant. The opening request performs a filtered lookup. Store the opaque ID privately. The examples use placeholders.

```sh
BASE=https://relay-ndr-rescue-2026.techsawyer250.chatgpt.site
curl -sS -X POST "$BASE/api/eval/conversations" \
  -H 'Content-Type: application/json' \
  -d '{"awb":"<tenant-awb>","tms_api_key":"<tenant-key>"}'

curl -sS -X POST "$BASE/api/eval/conversations/<conversation-id>/messages" \
  -H 'Content-Type: application/json' \
  -d '{"text":"Please try tomorrow evening"}'
```

The first result has `conversation_id` and `messages`. Later results contain only `messages`. Each message has one `text` field. An intentionally silent result is `{"messages":[]}`. A real confirmation can modify the supplied sandbox shipment. STOP takes effect immediately. The shared desk cannot enumerate evaluator threads.

## Limits and AI disclosure

Codex assisted with implementation, tests, interface and documentation. Runtime interpretation is local. The classifier was built from independently authored multilingual examples and can suggest clarifications only. There is no third-party language-model logging, voice simulation, real WhatsApp integration or collection of payment credentials.

This pilot uses a shared synthetic operations tenant. It has no production operator identity system or retention policy. Unfamiliar expressions and complex addresses can require a human. Scheduled wake-ups can be delayed. Native-language review, an independent held-out set, audited roles, a consent feed, channel delivery receipts, API monitoring and final courier outcome joins are the next production steps.
