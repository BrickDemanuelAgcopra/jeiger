# ADR-160 — Experiments: surfaces, assignment, exposures and conversions

- **Status:** Accepted
- **Date:** 2026-10-03
- **Task:** TASK-105a (the experiments API core; Bee is TASK-105b, the web 105c, the consoles 105d,
  the phone 105e)
- **Refs:** PRD `FLAG-1` ("A/B experiments"), `DATE-7` (Bee pilot) · feature map §37 row 3, §15 ·
  PDD §4 (`flags`: "experiments/cohorts") · ADR-015 (flags; its consequences promised P105 the
  `experiments` stub) · ADR-123 (price tests, the same hash) · PRD §12 q448, q713 (updated),
  q1076–q1081 (new)

## Context

Feature map §37 row 3 asks for "A/B tests & cohorts (Bee pilot, Suggest a Date, Liked You layouts)"
and gives one admin control, an experiment manager. P105 adds four pieces: variants, cohorts, exposure
logging and a results read model. Its acceptance has three parts: deterministic assignment, exposure
logging and cohort gating.

Some of this was already in place:

- P08 left an `experiments` stub. It has a key, a nullable `flag_key` and an opaque `definition_json`,
  and no entity.
- The flags already do deterministic hashing (`sha256(userId:salt)` over 10 000 buckets, ADR-015 §5).
  TASK-092c reused that hash for price tests.
- The flags already do cohorts: `beta` plus `targeting.cohort` is the invite list, and `countries` is
  geo. ADR-098 noted that `bee_pilot` is that arrangement's worked example.

Three things were not answered anywhere:

1. what an experiment is attached to;
2. what a "Liked You layout" or a Suggest a Date arm actually is;
3. how exposures and conversions are counted.

## Decision

### 1. A surface is code; an experiment is data

`EXPERIMENT_SURFACES` (`packages/contracts/src/experiments.ts`) is a closed catalogue, built the way
`FLAG_KEYS` is. A surface is a place in the code that reads an arm. It declares three things:

- the **flag whose audience it runs inside**;
- its **variant keys**, with the first as the control (the status quo);
- the **goals** it may count.

There are three surfaces: `bee_pilot` (`swipe`, `bee`), `suggest_a_date` (`shown`, `hidden`) and
`liked_you_layout` (`grid`, `list`). No document defines these arms, so they are recorded as q1076.

An experiment is a row: one run on a surface, with its own key. `/admin/experiments` refuses three kinds
of experiment:

- one on an uncatalogued surface;
- one with an arm the surface's code does not know;
- one without the control.

Each would split people into groups that all see the same thing.

### 2. Assignment: five gates, then the hash

`assignExperiment` (pure) answers an arm or `null`. The gates run in this order, and the first that fails
is the reason:

1. `not_running`;
2. `anonymous`;
3. `flag` — the surface flag, asked through `FlagsService.isOn` with the caller's own context;
4. `audience` — the flags' targeting vocabulary and rules, including "an unanswered dimension does not
   match";
5. `cohort` — a filter here, not the `beta` audience;
6. `traffic` — `bucket(userId, 'experiment:<key>:traffic') < trafficPct`.

The arm is then `bucket(userId, 'experiment:<key>')` laid over the weights.

**Cohort gating is gate 3.** An experiment never widens its flag. The Bee pilot's invite list and
countries are `bee_pilot`'s `beta` cohort and `countries`. Someone outside them is in no arm, is shown
the status quo and is not counted. This is tested with the real `evaluateFlag`, for four cases:

- someone outside the list;
- someone on the list but in the wrong country;
- someone on the list with no country;
- the flag off.

**Determinism** rests on two rules:

- The weights and goal are **frozen once an experiment starts**. They are editable as a draft only. The
  audience and traffic stay editable, because they decide who is in, not which arm.
- **Two salts.** Whether someone is in and which arm they get are independent, so raising traffic admits
  new people without moving anyone.

A test at 10 000 people holds the shares to within ±2 points, the flags' own tolerance.

`null` is the only failure answer. If the flag lookup fails, Redis is down and PostgreSQL then fails, or
an exposure write fails, the caller shows the control. An experiment exists to keep a change away from
most people.

### 3. Exposure: the server's arm, one row per person per experiment

`POST /experiments/:surface/exposures` carries no arm. The server recomputes it, so a client cannot
place itself in an arm or count itself in one it never saw.

`experiment_exposures` holds one row per person per experiment:

- the first arm recorded (the upsert never rewrites `variant`);
- first and last exposure;
- the first conversion.

It is PostgreSQL, not Cassandra. The results need exactly that grain (who was in which arm, and did they
convert after seeing it), and a per-impression log nobody reads would be a second copy to erase.

A Redis `SET NX` guard (`experiments:v1:seen:<key>:<user>`, one hour) lets one write per person per
experiment per hour through, so a page render is not a database write (q1079). `GET
/experiments/assignments` records nothing; a client posts the exposure when the arm is actually shown.

### 4. Conversions: a consumer per goal, after exposure, once

`ExperimentConversionsConsumer` listens to the two goals:

- `match.created` converts **both** people (q1080);
- `event.sent` converts its user actor.

One `UPDATE` sets `converted_at` only when all of these hold:

- the experiment counts that goal;
- the experiment is live (`running` or `paused`);
- `converted_at` is null;
- the event happened at or after the person's first exposure.

A redelivered event therefore changes nothing. A concluded experiment stops counting.

### 5. Results and the manager

`GET /admin/experiments/:key/results` returns, per arm: the weight, people exposed, people converted,
and the rate. The rate is `null` for an arm nobody saw. There is no significance test (q1077).

`GET …/:key/assignment?userId=&country=&platform=` is the QA lookup. It shows which gate keeps a
person out, and their exposure row.

The manager's states are `draft → running ⇄ paused → concluded`:

- a paused experiment shows everyone the control (q1078);
- conclude may name a winner from the arms;
- only a draft may be deleted;
- a partial unique index allows **one running or paused experiment per surface**.

Every write is audited in its own transaction, under `permission.flag.read` and `permission.flag.edit`.
Whoever may change who sees a feature may change who sees an arm of it.

### 6. What other modules get

`ExperimentsReader` gives other modules exactly three things: `assignments`, `assignmentFor` and
`expose`. They never get the audience, the weights or the counts (the `FlagsReader` rule). TASK-105b's
Bee reads `bee_pilot` through it. TASK-105c's clients read `GET /experiments/assignments` and post
exposures.

### 7. Clients post the exposure where the arm is on screen (TASK-105c)

The web reads every arm once per request (`GET /experiments/assignments`, which records nothing) and
renders each surface through a table keyed by the catalogue's variants, so a variant without a
rendering fails the typecheck and an arm string the build does not know draws the control. The
exposure is posted by `ExposureBeacon` from a browser effect, through the web's BFF (the session and
the edge's country travel with it) — never from a Server Component render, which a link prefetch also
runs — and only beside the arm it describes: Liked You once somebody is laid out, Suggest a Date where
an active match is drawn (PRD §12 q1090). Bee needs no beacon: `GET /me/dating/bee` exposes the
reader itself (ADR-161 §2), and the web reads it only where an arm of `bee_pilot` is drawn (q1089).

**The phone (TASK-105e)** follows the same rules with its own transport. Before its copy was written,
the tables and the Bee rules a second client could decide differently (`likedYouLayoutOf`,
`suggestADateOffered`, `beeProposalStepOf`, the draft and its refusals, `beeWhyOf`) moved to
`@jeiger/contracts`, and the web re-exports them under its old names. The phone reads
`GET /experiments/assignments?platform=ios|android` with the screen's own read, and its
`ExposureBeacon` posts `{ platform }` straight to the API from an effect once the screen has drawn the
arm — a phone has no prefetch and no cookie, so there is no BFF and no CSRF header. The full Liked You
cards are one per row on a phone in both arms (q1093).

### 8. The manager draws only what the service accepts (TASK-105d)

System ▸ Experiments lists the surface catalogue (and which experiment holds each surface) and every
run. An experiment's page offers exactly the transitions `experimentTransition` allows from its state,
the same function the service asks under its row lock, plus delete for a draft only. The editor's
share boxes are the surface's own variants, typed as percentages and sent as whole basis points. A
new draft starts as an even split with the remainder on the control, so its shares always add up to
100%. Once an experiment starts, its arms and goal are drawn read-only and **sent back unchanged** in
hidden fields, because `PUT` replaces every field and the service refuses any change to them
(`frozen`). The audience is the flags' targeting JSON, parsed with `FlagTargetingSchema` before any
request. Results show counts and a rate per arm. An arm nobody was shown gets a dash, never 0%, and
the converted columns are dashes when there is no goal. The who-is-in lookup is a GET form over
`…/assignment`, so its answer is a URL an operator can share, and every exclusion is worded from a
table held to `EXPERIMENT_EXCLUSIONS`. Dating ▸ Bee/Experiments lists the runs on the Dating surfaces
and links here. It never edits an experiment.

## Consequences

- The `experiments` stub is reshaped by `1789010500000-Experiments`, whose `down` gives back P08's stub.
  `experiments_state_check` is built from `EXPERIMENT_STATES`, so it joins the CHECK-catalogue
  snapshot.
- **A new surface is a code change.** It is a catalogue entry, plus the code that reads its arm. A new
  goal is a handler on the consumer that knows whose conversion the event is.
- The exposure route carries no `@Requires()`. The sweep waives it `universal`: it records the caller's
  own exposure and grants nothing.
- Erasure deletes a person's exposures, so a concluded experiment's counts can shrink (q1081).
- A/B results now have a producer, but it is a run's read model and not an `analytics_facts` metric
  (q713).

## References

- `packages/contracts/src/experiments.ts`
- `apps/web/src/lib/experiment-arms.ts`, `src/lib/server/experiments.ts`,
  `src/components/experiments/exposure-beacon.tsx`, `src/app/api/experiments/[surface]/exposures/route.ts`
- `apps/api/src/modules/flags/experiments/` and `src/migrations/1789010500000-Experiments.ts`
- `apps/api/test/modules/flags/experiment-evaluator.test.ts`, `experiments.service.test.ts`,
  `test/integration/experiments.integration.test.ts`
