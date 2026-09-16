# The Phase 2 quality gate

**P57 · TASK-057 · PDD §18 · PDD §19 step 2 · PRD §7.2 · PRD §8**
Recorded 2026-09-16. ADR-065 is the reasoning; this is what was run and what it said.

Phase 2 — groups, the unified event engine, cost sharing, RSVPs, venue bookings, the three
consoles and the phone — was built across fifteen prompts (P42–P56). This is the first time
the whole of it has been gated, and the gate's most useful output is the same as P35's: the
things it found, rather than the things it confirmed.

---

## What it found

### 1. Three integration defects, unrun since P41

`test:integration` had not been executed since P41b. Thirteen prompts each recorded — correctly
— that nothing they changed needed it: no migration, no entity, no store query. Thirteen correct
local decisions add up to a suite nobody has run for three weeks, and it had three real failures
in it.

| Failure                                                                         | Cause                                                                                                                                                                                                                                                                                             |
| ------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `column "match_id" of relation "event_drafts" does not exist` (×3)              | `masonry.integration.test.ts` builds its schema from a **hand-listed subset** of migrations. P43 adds `event_drafts.match_id` at the end of the _event_ migration and `EventDraft` declares it; the list was never extended. Every `EventDraftStore.insert()` in that suite has failed since P43. |
| "refuses to enable a template with an empty body" resolved instead of rejecting | The test enabled `new.event_invitation` and expected the `enabled_has_body` constraint to refuse it. **P46 wrote that template's copy**, so the row has a body and enabling it is legal. The assertion had quietly become a claim about the seed.                                                 |
| `expected [201, 201] to have a length of 1`                                     | "Exactly one of three concurrent retries gets a 201" is a claim about the _scheduler_. A retry arriving after the first request finished is replayed the stored response — status and all — which is a second 201 with the same `chargeId`, and is exactly right.                                 |

Each is fixed, and each fix is described in ADR-065 §§4–6 with the rule it generalises to.

### 2. PDD §18 was an inventory nothing checked

`apps/api/test/quality/testing-strategy.test.ts` now holds one row per scenario §18 names and
per flow PRD §7 names. Phrases are matched **verbatim against the documents**; subtracting every
claimed phrase from a §18 bullet must leave nothing but punctuation; a covering suite must
contain the title it claims; and **a waiver must name a task that is still open**, so the prompt
that completes TASK-059 fails this test until the load run it promised exists.

Five scenarios are waived today, each with the task that owns it:

| Scenario                                    | Owner    | Why there is nothing to test yet                                                                                           |
| ------------------------------------------- | -------- | -------------------------------------------------------------------------------------------------------------------------- |
| RPS commit-reveal with forged reveals       | TASK-058 | `src/modules/game` holds no TypeScript.                                                                                    |
| Settlement with Stripe test mode            | TASK-077 | Subscriptions settle against Stripe test mode already; the _cost-share_ settlement §18 means has no code.                  |
| 1,000 concurrent Colyseus rooms             | TASK-059 | `apps/game` is still P06's placeholder; `smoke.sh` exempts it by name.                                                     |
| Notification burst on cycle open            | TASK-060 | A cycle is an RPS concept, and RPS cycles do not exist yet.                                                                |
| E2E: product → Date Event → RPS → confirmed | TASK-062 | The journey exists as far as **Sent** with the RPS scheme selected; there is no room, no pick and no result to confirm on. |

### 3. PRD §7.2 had never been walked

P52 covers its first two steps; P53 covers the counter-proposal loop for a **Date Event with one
invitee**, where the event goes straight from `Sent` to `Confirmed`. `PartiallyAccepted` cannot
occur with one guest, so nothing in any browser had produced it.

`apps/web/e2e/meetup-journey.spec.ts` and `apps/mobile/e2e/meetup-journey.test.ts` now do, and
both counter with a **percentage** — the asymmetry the cost-share module exists for. See
ADR-065 §2.

### 4. Two defects in a fixture that had never run

`apps/mobile/e2e/support/fixtures.ts` read `accessToken` off a login response whose shape is
`{ user, tokens }` — so every authenticated call would have gone out as `Bearer undefined` — and
granted no entitlements where its `apps/web` sibling writes four, so `POST /events` would have
been refused at step 4 of the pipeline. Both were invisible because the Detox suite has never
been executed. PRD §12 q331.

---

## Coverage

<!-- RESULTS:COVERAGE -->

---

## The rest of the gate

<!-- RESULTS:GATES -->

---

## What this gate did not do

<!-- RESULTS:CAVEATS -->
