# ADR-065 — The Phase 2 quality gate, `v0.2.0` and the pilot region

**Status** Accepted · 2026-09-16 · P57 · TASK-057
**References** PDD §18 · PDD §19 step 2 · PRD §7.2 · PRD §8 · ADR-042 (the Phase 1 gate) ·
ADR-046 (release pipeline) · ADR-049 (first staging release) · CLAUDE.md (Testing & quality gates)

## Context

ADR-042 checked whether the gates CLAUDE.md states were the gates the repository applied, and
found that four of them were not. Phase 2 — groups, the unified event engine, cost sharing,
RSVPs, venue bookings, the three consoles and the phone — was then built across fifteen prompts
(P42–P56) without the whole ever being gated again.

Four things were true going in, and all four are the reason this ADR exists rather than a task
record alone.

1. **The `test:integration` suite had not been run since P41.** Thirteen prompts each recorded,
   correctly and honestly, that they had not run it — no migration changed, no store query
   changed, the browser suites covered the path. Thirteen correct local decisions add up to a
   suite nobody has executed for three weeks, and it had **three real failures** waiting in it.

2. **PDD §18 is an inventory nothing checked.** Every phase gate so far has answered "which of
   the scenarios the design document names do we actually have?" by reading, and P35 could only
   report two missing load scenarios because it happened to notice.

3. **PRD §7.2 had never been walked.** P52 covers its first two steps and P53 covers the
   counter-proposal loop — for a _Date Event with one invitee_, where the event goes straight
   from `Sent` to `Confirmed`. `PartiallyAccepted` is a state that cannot occur with one guest,
   and nothing in any browser had ever produced it.

4. **`api-core` had been in `CrashLoopBackOff` in staging for two and a half days** — 502
   restarts — while every other pod was Running and Helm reported `v0.1.0` as `deployed`.

## Decisions

### 1. PDD §18's inventory becomes a test, and its waivers expire by themselves

`apps/api/test/quality/testing-strategy.test.ts` holds one row per scenario PDD §18 names and
per flow PRD §7 names. Each resolves either to a **suite that exists and contains a test whose
title says so**, or to a **waiver naming the task that owns it**.

Three properties make it a gate rather than a list:

- **The documents are read, not restated.** Each row's phrase must appear verbatim in the
  section it cites — and once every declared phrase is subtracted from a §18 bullet, _nothing
  may remain of it but punctuation_. A scenario added to the design document is a failing test
  until somebody claims it or waives it.
- **A covering suite must exist and contain the named title**, so a renamed suite or a
  re-titled test stops covering what the table says it covers.
- **A waiver names an open task.** `TASK-058`, `TASK-059`, `TASK-060`, `TASK-062` and
  `TASK-077` each own a scenario that has no subject yet; moving one of those lines into
  `Completed_Tasks.md` fails this test until the suite it promised is here. The prompt that
  completes TASK-059 does not have to remember this file.

This is ADR-042's `coverage-exclusions.test.ts` move applied to the other half of the strategy:
the rule is mechanical, so the next phase gate starts from a list rather than from a reading.

### 2. PRD §7.2 is walked in a browser and on a phone, and it counters with a **percentage**

`apps/web/e2e/meetup-journey.spec.ts` (three browser contexts) and
`apps/mobile/e2e/meetup-journey.test.ts` follow §7.2's five steps in order, and both choose a
_share_ counter-proposal rather than a time or a venue. That is not a detail.

Approving a time or a venue moves the event and merely tells whoever had already accepted.
Approving a **share** runs `reapportionForCounter` over everybody else, and anybody whose share
moved is **put back to `Invited` with a fresh link** — an acceptance of 33% is not an acceptance
of 39%. So the event does not confirm when the organizer approves the counter; it confirms when
the other guest accepts the new terms. That is the rule the cost-share module exists for, and no
test outside the unit suite had ever produced it.

The two specs are deliberately not one spec twice: the browser one starts at a masonry card and
walks the organizer's form, because that is where a person plans an event; the phone one starts
at a link arriving in a message, because that is where a phone is the natural device.

### 3. The pilot region is **one `geo_feature_rules` row**, and the script says what that means

PDD §19 step 2 says "enable Meetup Events and cost sharing for a pilot region". Three things
about that sentence are true and none is visible from a console, so
`infra/release/pilot-region.sh` and `docs/ops/PILOT-REGION.md` state each of them and the script
executes each against a live API:

- **There is nothing to enable.** `EVENT_TYPE_RULES` gives `meetup` a `flagKey` of `null`, so
  Meetup Events have been on everywhere since P23. Step 2 is a _restriction to one market_.
- **One `allowed: true` row is an allow-list for the whole key** (`evaluateGeoFeatureRules`
  semantic 3), so enabling the pilot removes the capability from every other country in the same
  instant.
- **A caller whose country cannot be established is refused** — which, on a deployment behind no
  edge, is everybody. The script probes that case rather than leaving it to be discovered.

And a fourth, recorded as PRD §12 q328 rather than solved: **the two capabilities step 2 names
are one dial.** Every mutating cost-share route is gated by `event.create.<eventType>` and
`FEATURE_KEYS` has no `costshare.*` member, so negotiation cannot be piloted apart from the
event kind it happens on. Inventing a key would put a row in `entitlements` that every plan has
to grant; whether the two are ever sold apart is a product decision.

The region is `CA`, which is a derivation and not a choice: PRD §12 q212 already established it
as the only country code any requirement states, and `GeoStagingSeedContributor` already seeds
it. **Which market actually launches remains open.**

### 4. A concurrency test asserts the invariant, not the scheduler

`idempotency.integration.test.ts` asserted that exactly one of three concurrent retries gets a 201. That is false: a retry arriving after the first request has _finished_ is replayed the
stored response — status and all — which is a second 201 carrying the same `chargeId` and is
exactly right. `Promise.all` makes requests concurrent, not simultaneous, so the assertion was
about the machine's scheduling, and on a loaded one it failed.

It now asserts what the interceptor promises: **one charge**. Every 201 carries the same
`chargeId`; every non-201 is a 409 `idempotency_conflict`. Correct behaviour reported as a
defect is the worse of the two ways a gate can be wrong, because it teaches people to re-run it.

### 5. An integration suite that builds a subset of the schema is a suite that will drift

`masonry.integration.test.ts` builds its schema from a hand-listed subset of migrations. P43
added `event_drafts.match_id` at the end of the _event_ migration, `EventDraft` declares it, and
the list was never extended — so every `EventDraftStore.insert()` in that suite has failed on a
missing column since P43.

The immediate fix is one line. The question it raises — should a suite run a subset of the chain
at all, against one shared schema built by the whole chain? — is PRD §12 q330, because the
alternative is slower per suite and cannot drift, and choosing between them is a decision about
how the suite runs rather than a defect.

### 6. A test whose premise is the seed will expire when the seed changes

`notification.integration.test.ts` enabled `new.event_invitation` and expected the
`notification_templates_enabled_has_body` constraint to refuse it. P46 wrote that template's
copy (`invitation-copy.ts`), the row has a body, enabling it is legal — and the assertion had
quietly become a claim about the seed rather than about the constraint.

It now _creates_ the condition it tests (`SET enabled = true, body = ''`). A test about a
constraint should construct the state the constraint refuses, not rely on which rows happen to
be in it.

## Consequences

- **The next phase gate starts from a list.** TASK-075 (Phase 3) inherits four waivers that name
  it or its neighbours; each will fail until the suite exists.
- **`test:integration` has to be run at a phase gate even when no prompt needed it.** Thirteen
  correct "not run" decisions produced three weeks of silent breakage, and the only place that is
  cheap to catch is here.
- **The pilot is reversible with one command** (`--off`) and the reversal is verified the same
  way the enable is — by asking `can()`, not by reading a 200.
- **A pilot on a deployment behind no edge serves nobody.** That is correct behaviour and a real
  operational trap; PRD §12 q329 asks whether a deployment should have to declare that it is
  behind a trusted edge.
