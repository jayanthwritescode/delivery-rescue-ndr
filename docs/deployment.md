# Deploy and operate Relay

[Public desk](https://relay-delivery-ndr.vercel.app) · [API health and backend Git SHA](https://relay-delivery-ndr.vercel.app/api/health) · [Source on main](https://github.com/jayanthwritescode/delivery-rescue-ndr)

There are two complete runtime targets. Vercel serves the live web app and forwards API requests to a Cloudflare Worker with managed D1 through Sites. The portable container uses Node 24 and SQLite on persistent storage. Use a different **sandbox** account for each independent installation. Never put production shipments on the shared, unauthenticated demo.

## Local setup

```sh
git clone https://github.com/jayanthwritescode/delivery-rescue-ndr.git
cd delivery-rescue-ndr
npm ci
npm run setup
npm run setup -- --evaluator
npm run build
npm start
```

The two setup commands preserve nonempty values and create missing sandbox keys via `POST /v1/sandbox/tenants`. The second is optional for the desk. It creates two disposable evaluator shipments to detect the shared placeholder phone used by sandbox-created records. It stores only the digest of that sentinel. Run setup before starting the server, or restart after changing configuration. If provisioning temporarily fails, rerun the command.

Open [localhost](http://127.0.0.1:3000). The process applies new migrations from `drizzle/` in filename order, including on the first run. The first page loads in the background. Use **Shipments → Test shipment** for a new live case. Use **Sync TMS** to start a pass when idle. Allow several minutes for the initial 40 pages. A dashboard filter changes the local list and leaves aggregate metrics unchanged.

## Configuration

Keep `.env` private with mode 600. `.env.example` lists the defaults. Use a secret manager for deployment. Never use a Vite-prefixed variable for these values.

| Setting | Purpose |
| --- | --- |
| `RELAY_SECRET` | Required. 64 hexadecimal characters from 32 random bytes. Setup generates it. Back it up independently and reuse it across releases. |
| `TMS_API_KEY` | Required for the demo desk. Server-only sandbox key. |
| `ENABLE_EVAL` | Exactly `true` enables both unauthenticated judge routes. No default-key substitution. |
| `EVAL_TMS_API_KEY` | Independent test account used only by the local smoke script. Never configure this as the deployed demo key. |
| `HOSTED_TMS_API_KEY` | Optional separate hosted sandbox key in local tooling, provisioned with `npm run setup -- --hosted`. Set it as `TMS_API_KEY` on the host. |
| `SANDBOX_SHARED_PHONE_DIGEST` | Optional SHA-256 digest for the verified shared synthetic phone. Other contacts retain phone-level suppression. |
| `EXCLUDE_AWBS` | Optional comma-separated demo backfill exclusions for external controlled probes. Empty by default. Does not filter evaluator lookups. |
| `DATABASE_PATH`, `HOST`, `PORT` | Node only. Defaults to `.local/relay.sqlite`, loopback, port 3000. |
| `POLL_MINUTES` | Full pass interval after a completed scan. Default 15. |
| `COST_OUTBOUND`, `COST_INFERENCE`, `COST_INFRA`, `COST_HUMAN` | Nonnegative INR assumptions. Defaults 0, 0, 0.05 and 5. See [measurement contract](architecture.md#measurement-contract). |

A changed server secret changes the tenant fingerprint and makes the old sealed credentials unreadable. Do not rotate it by simply replacing the value. Migrate encrypted records and tenant references under controlled maintenance first.

## Container with a mounted disk

```sh
docker build -t relay-ndr .
docker volume create relay-data
docker run -d --name relay --restart unless-stopped \
  --env-file .env -e HOST=0.0.0.0 -e PORT=3000 -e DATABASE_PATH=/data/relay.sqlite \
  -p 127.0.0.1:3000:3000 -v relay-data:/data relay-ndr
curl --fail http://127.0.0.1:3000/api/health
```

Use a minimal environment file containing only server settings. Keep one always-on instance with a writable persistent disk at `/data`, a TLS endpoint and the health path above. Preserve the disk and secret on redeploy. The Node loop checks for due work every two seconds. Do not place this SQLite target on a disposable serverless filesystem. Store backups securely using SQLite’s online backup mechanism or a stopped instance. The [container workflow](https://github.com/jayanthwritescode/delivery-rescue-ndr/actions/workflows/container.yml) builds the image, runs tests, checks the health and HTML endpoints, writes a probe table, restarts the container and reads that table.

## Vercel web deployment

The [Vercel desk](https://relay-delivery-ndr.vercel.app) builds from `main` using [vercel.json](../vercel.json). Vite generates `dist/client/index.html`. Publish only `dist/client` so the browser receives the app at the root and the Node and Worker bundles stay outside the public directory. The customer route `/chat/:token` loads that same index on direct visits and reloads.

Vercel forwards `/api/*` requests to the public Relay Worker through an [external rewrite](https://vercel.com/docs/routing/rewrites). Both URLs use the same D1 records, TMS credentials and reminder schedule. No new database, scheduler or Vercel secrets are needed. The Worker must remain available. Check the frontend commit in Vercel's deployment details. The version at `/api/health` identifies the Worker release. Publish backend changes through Sites separately.

## Hosted Worker

1. The repository’s `.openai/hosting.json` binds the existing Relay project to D1 as `DB`. Preserve that identity when updating the same deployment. Fresh deployments need their own Sites project and binding.
2. Set the hosted demo key, stable secret, evaluator switch and synthetic phone digest as secret runtime values. Sites applies the ordered SQL migrations before Worker publication. Append new migrations and preserve applied files.
3. Build from a clean, pushed commit with `npm ci && npm run build`. The build emits a Worker module at `dist/server/index.js` with the React assets, and a separate Node entry at `dist/server.js`. The Worker needs the D1 binding. A static-only upload cannot run the desk.
4. Publish the exact commit and its packaged output through the Sites source and deployment workflow. In Codex, ask Sites to update this existing project from the clean checkout, preserving D1, secrets and public access. Sites uses its own source publishing workflow. A GitHub push runs CI but does not update the public Worker by itself.
5. Compare the API health SHA with the published Worker commit, verify anonymous access and run the smoke suite below. Roll back code by publishing a compatible previous release. Database changes persist independently, so make schema changes backward compatible.

The [maintenance workflow](https://github.com/jayanthwritescode/delivery-rescue-ndr/actions/workflows/maintenance.yml) requests a wake-up every ten minutes. It uses a [standard public runner](https://docs.github.com/en/billing/concepts/product-billing/github-actions) and carries no credentials. Each POST to `/api/maintenance` accepts only an empty JSON object. The caller cannot choose a clock, shipment or action. The server advances due tasks, and the runner repeats bounded batches while work remains. The dashboard also advances due work on reads. The customer chat checks its own deadline. All state, quotas and claims live in SQL. [GitHub schedules can be delayed](https://docs.github.com/en/actions/reference/workflows-and-actions/events-that-trigger-workflows#schedule), so deadlines are eligibility times. Monitor the last sync, pending operations and workflow history. Use a monitored queue or native scheduler with alarms for contractual response times.

## Verification and incidents

```sh
git fetch origin main
git rev-parse HEAD origin/main
curl --fail https://relay-delivery-ndr.vercel.app/api/health
npm run smoke -- https://relay-delivery-ndr.vercel.app
```

The smoke command **creates and mutates five fresh test shipments** using the independent evaluator key. Send it only to a trusted Relay deployment. It checks JSON envelopes, no mutation before confirmation, the address serviceability path, duplicate consent, STOP silence, shipment fields, exactly one external event and cross-tenant isolation. Quota waits are intentional.

- On a sync error, check the configured key and last completed page. Retry from the console or wait for the automatic retry. Keep the cursor and database intact.
- For uncertain writes, check the timeline and use **Verify with TMS**. If it still cannot confirm, ask operations to reconcile with the courier. Do not invent a fresh key to force a retry.
- For secret exposure or unintended public data, restrict site access, disable evaluation, preserve audit records, rotate affected upstream credentials and investigate before resuming. Configure access controls and retention before accepting real customer data.
