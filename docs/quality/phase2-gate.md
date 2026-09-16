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

`pnpm --filter api test:cov` — both projects, one merged report, thresholds enforced:

    Test Files  360 passed (360)
         Tests  6899 passed | 7 skipped (6906)
    All files   |  88.00 stmts |  80.04 branch |  86.64 funcs |  89.44 lines   (exit 0)

**Branches clears by six branches** (11,850 / 14,804). Thin on purpose, for the
reason P35 gave: what is left is mostly TypeORM query-builder chains, and testing
those with fakes measures the fake. `docs/quality/phase2-coverage.txt` has the
five files a prompt needing margin should start with, the three suites this
prompt added, and the one exclusion it argued for.

---

## The rest of the gate

| Gate                  | Command                                              | Result                                        |
| --------------------- | ---------------------------------------------------- | --------------------------------------------- |
| lint, typecheck       | `turbo run lint typecheck`                           | 23/23 successful                              |
| unit + integration    | `pnpm --filter api test:cov`                         | 360 files, 6899 passed, 7 skipped             |
| formatting            | `pnpm format:check`                                  | clean — **it had been failing since P55**     |
| advisories            | `pnpm audit --audit-level=high`                      | exit 0 (4 moderate, unchanged)                |
| shell                 | `shellcheck` over `git ls-files '*.sh'`              | 50 scripts, exit 0                            |
| chart                 | `infra/helm/jeiger/verify.sh`                        | both snapshots match                          |
| PRD §7.2 in a browser | `playwright test e2e/meetup-journey.spec.ts`         | **1 passed in Chromium, 1 passed in WebKit**  |
| PRD §7.2 on a phone   | Detox                                                | **written, not run** — see below              |
| release               | `deploy.sh --environment staging --tag v0.2.0`       | smoke **24/24**, revision 8                   |
| PDD §19 step 1        | `flag-rollout.sh --to 10 / --to 100 / --enable`      | realised 10.65% at 10%, then enabled          |
| PDD §19 step 2        | `pilot-region.sh --environment staging --country CA` | **11 passed, 0 failed**                       |
| funnel dashboard      | every panel expression against live Prometheus       | created 6 → sent 6 → accepted 2 → confirmed 1 |

The release and the pilot are transcribed in
`infra/release/evidence/p57-staging-release.txt`; the dashboard in
`docs/ops/evidence/event-funnel-verified.txt`.

### Two more defects, found by releasing

Neither was reachable from a test suite, and both are in ADR-065's terms the
argument for cutting a release at a phase gate rather than at the end of a phase.

**`approve` and `reject` of an invitation had returned 400 since P46** — by link
and in-app, two of `CS-5`'s three answers. `target: ES2023` turns on
`useDefineForClassFields`, so `pct?: number` on the DTO is an own property with
value `undefined` on every instance; the approve/reject branch of the answer
union is `.strict()` and does not know that key. The `counter` branch tolerates
it, which is why the only answer anybody had tested was the one that is immune.
Found by walking §7.2 in a browser. `asSubmitted()`; PRD §12 has no question for
this one because it is simply fixed.

**The v0.2.0 image would not boot.** `api-core`, `api-worker` and `indexer`
crash-looped on `ReferenceError: Cannot access 'roundHalfFloor' before
initialization` in `temporal-polyfill` — the shape P10 documented for
`@getbrevo/brevo`, needing OTel's ESM loader hook _and_ the application's module
graph together. `node dist/main.js` without the preload boots, and importing the
package on its own **inside the same image** succeeds. The release gate caught it
and rolled back to v0.1.0 before the smoke suite ran.

---

## What this gate did not do

**The Detox journey is written and has not been run.** `@config-plugins/detox`
still publishes `peerDependencies: { expo: "^53" }` against SDK 57 — re-checked
against the registry in this session, as P34 and P56 each re-checked it in
theirs. Running it means writing a prebuild plugin of our own plus a cold Gradle
build and an emulator, which did not fit beside the release. What this task did
do is fix the two fixture defects that would have failed it on its first line
(PRD §12 q331), so the next attempt starts from a working fixture rather than
from a red herring. TASK-075 inherits it.

**The three Playwright suites were not re-run against staging.** The §7.2 journey
ran against the local stack. P41b's note still stands: all three skip against a
non-local `DATABASE_URL` and run here only because staging happens to be backed
by the same compose database.

**`api-core` does not honour "boot never depends on a store being reachable" for
Redis.** Measured, not inferred: with PostgreSQL unreachable it listens in **6
seconds**; with Redis unreachable it had not listened after **198 seconds**, and
with every store unreachable not after **389**. `EventBusRegistry.onApplicationBootstrap`
awaits `ensureGroups()` — an `XGROUP CREATE` — for every consumer before
`app.listen()`, on a connection configured to retry forever. The startup probe
allows 120 s, so a Redis outage becomes a crash-loop across every replica, which
is the failure CLAUDE.md's rule exists to prevent. It is also silent: 80 bytes of
stdout, both of them Node warnings. **Not fixed here** — it is a change to
startup semantics that needs its own prompt and integration tests, and a wrong
fix would leave consumers silently not running. PRD §12 q332.

**No load run.** PDD §18's masonry scenario was measured at P35 and nothing in
Phase 2 changed the feed; the other two load scenarios have no subject yet
(TASK-059, TASK-060) and are waived in the inventory gate.

**What a coverage number cannot do.** Not one of the six defects this gate found
would have been caught by a higher percentage. Three were tests that passed while
asserting something that had stopped being true; two were paths no test
exercised; one was only reachable by running the built image.
