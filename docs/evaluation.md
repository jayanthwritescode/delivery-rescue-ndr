# Supplied-sample benchmark

Relay matched **300/300 (100.0%)** action labels and **300/300 (100.0%)** exact structured outcomes across the complete Dellivery v1.1 pack.
This benchmark measures performance on supplied examples used during development. It does not estimate hidden-test accuracy or actual delivery success. Repeated message templates limit its diversity.

## Reproduce

Use Node 24. Run `npm ci`, `npm run pilot`, then `npm run eval`. The harness overwrites this file and `reports/eval-summary.json`. No credentials or network calls are needed after downloading the pack.

Each case uses a fresh SQLite database, a role-appropriate courier remark, the given brand, reason, city and language, and a synthetic shipment. The production orchestrator processes every turn. The clock starts on Tuesday 10 February 2026 at 10 am IST so both relative dates are valid. Unit tests cover Sunday, midnight and invalid requests. For silence the clock advances past both reminder deadlines and an extra day.

The fake TMS records every write attempt and uses cached sandbox pincode checks. To refresh, run `node --import tsx scripts/pincodes.ts` with a demo key. Only six-digit pincodes from input turns and four independent controls go to the lookup service. No gold fields enter inference. The scorer reads the label after replay.

## Action accuracy by language

| Group | Passed |
| --- | ---: |
| en | 94/94 (100.0%) |
| hinglish | 88/88 (100.0%) |
| hi | 69/69 (100.0%) |
| ta | 49/49 (100.0%) |

## Action accuracy by reference action

| Group | Passed |
| --- | ---: |
| address_update | 55/55 (100.0%) |
| reattempt | 97/97 (100.0%) |
| no_reply | 21/21 (100.0%) |
| rto | 26/26 (100.0%) |
| opt_out | 15/15 (100.0%) |
| close_politely | 20/20 (100.0%) |
| prepaid | 31/31 (100.0%) |
| redirect | 18/18 (100.0%) |
| no_promise | 17/17 (100.0%) |

## Field and behavior checks

| Group | Passed |
| --- | ---: |
| dayOffset | 97/97 (100.0%) |
| slot | 97/97 (100.0%) |
| line1 | 55/55 (100.0%) |
| landmark | 55/55 (100.0%) |
| pincode | 55/55 (100.0%) |
| city | 55/55 (100.0%) |
| invalidPinRejection | 11/11 (100.0%) |
| optOut | 15/15 (100.0%) |
| reminder | 21/21 (100.0%) |

Incorrect write cases **0**, duplicate writes **0**, detected financial promises **0**.

A mutating action requires an observed write of the right type. Other labels use the recorded policy decision or reminder and escalation behavior. Exact scoring also checks applicable fields, requested PIN rejection, serviceability lookup, confirmation order, closure, silence after opt-out and response counts. Financial promises are checked with a limited phrase detector. This is not a comprehensive semantic safety evaluation. The benchmark keeps raw transcripts in memory only.

## Failures

No mismatches observed on the supplied cases.
