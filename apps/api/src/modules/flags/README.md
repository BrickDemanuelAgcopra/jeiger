# `flags` module

**PRD areas:** `FLAG-1` (and `CFG-2`'s audit half) · **Implemented by:** P08 · TASK-008 ·
**Source of truth:** PDD §4, §5.2 `feature_flags`, §6 step 1, §19 · Feature map §37 ·
`docs/adr/ADR-015-feature-flags.md`

Step 1 of the PDD §6 entitlement pipeline. Nothing in Phases 1–5 can ship dark without it, and
CLAUDE.md makes it a standing rule: new capabilities ship behind flags defaulting off.

## What it owns

| File                              | Role                                                                               |
| --------------------------------- | ---------------------------------------------------------------------------------- |
| `entities/feature-flag.entity.ts` | `feature_flags(key, state, rollout_pct, targeting_json, updated_by, updated_at)`   |
| `flags.service.ts`                | `isOn` / `evaluateAll` / `allowsFeature`, plus the audited admin writes            |
| `flag-evaluator.ts`               | the targeting matrix and the four states, as a pure function                       |
| `rollout.ts`                      | `sha256(userId:key)` bucketing — deterministic, key-salted, monotonic in the pct   |
| `flag-cache.ts`                   | cache key naming and entry encoding (pure), including the absence tombstone        |
| `flag-context.ts`                 | builds a `FlagContext` from the request — **never** from client-supplied targeting |
| `flags.controller.ts`             | `GET /api/v1/flags/evaluate` — `@Public()`, booleans only                          |
| `admin-flags.controller.ts`       | `/api/v1/admin/flags` — list, read, set, remove; audited                           |
| `seed/flag-defaults.ts`           | all twenty flags off; called by the migration _and_ `db:seed`                      |

The **catalogue** — which flags exist, what each is for, where it comes from and which entitlement
keys it gates — lives in `packages/contracts/src/flag-keys.ts`, with the states and targeting
vocabulary in `flags.ts`, because the Super Admin flag manager validates the same shapes.

## Reading a flag

```ts
// `@Global()`: inject `FlagsService`, import nothing.
if (!(await this.flags.isOn('masonry_home_v2', context))) return legacyFeed();

// PDD §6 step 1, by entitlement key — what P14's can() calls:
if (!(await this.flags.allowsFeature('event.create.date', context))) return deny('flag');
```

`FlagsReader` is the whole read surface: three methods that answer yes or no. A module that could
read `targeting_json` would eventually branch on a country or a plan inside it, which is what
CLAUDE.md's absolute prohibitions forbid. Never read the `feature_flags` table from another module.

## The rules, in one place

| state      | on when                                                       |
| ---------- | ------------------------------------------------------------- |
| `disabled` | never                                                         |
| `enabled`  | targeting matches                                             |
| `beta`     | targeting matches **and** the caller is in `targeting.cohort` |
| `rollout`  | targeting matches **and** `bucket(userId, key) < rolloutPct`  |

Targeting is **AND across dimensions, OR within one**. An absent dimension constrains nothing; a
present dimension the context cannot answer **does not match** — deny-by-default, so a flag
restricted to `countries: ['US']` is off for a caller whose country is unknown. `beta` and `rollout`
are off for anonymous callers: there is no identity to place in a cohort or a bucket.

Every failure resolves a flag **off**, never on: a Redis outage falls through to PostgreSQL, a row
that no longer parses is logged and treated as unset, and a flag with no row is its shipped default.

## Invalidation

A write deletes the one Redis entry that changed. That is the whole cross-pod invalidation — the
cache is Redis, not process memory, so no replica holds a private copy. `flag.updated` is published
afterwards for the consumers that live in another process (`apps/game`, `apps/web`'s
`revalidateTag`, P89 analytics); it carries the key, state and percentage, never the rule.

There is deliberately **no in-process cache**. `EventBusRegistry` groups consumers by owning class,
so replicas of one class share a group and a `flag.updated` message reaches exactly one pod — a
per-pod memo invalidated by that event would leave every other pod stale.

## Experiments (`experiments/`, TASK-105a)

An experiment runs on a catalogued **surface** (`EXPERIMENT_SURFACES` in `@jeiger/contracts`):
a place in the code that reads an arm, with the flag whose audience it runs inside, its arms
(control first) and the goals it may count. A surface is code; an experiment is a row.

| File                                     | Role                                                                   |
| ---------------------------------------- | ---------------------------------------------------------------------- |
| `experiment-evaluator.ts`                | five gates, then the flags' hash with two salts — pure                 |
| `experiments.store.ts`                   | SQL for `experiments` and `experiment_exposures`                       |
| `experiments.service.ts`                 | `ExperimentsReader` (`assignments`, `assignmentFor`, `expose`) + admin |
| `experiments.controller.ts`              | `GET /experiments/assignments`, `POST /experiments/:surface/exposures` |
| `admin-experiments.controller.ts`        | `/admin/experiments` — `permission.flag.*`, audited                    |
| `experiment-conversions.consumer.ts`     | `match.created` / `event.sent` → `converted_at`, once, after exposure  |
| `experiments-data-rights.contributor.ts` | erasure deletes a person's exposures; export lists them                |

```ts
// A module reads an arm through ExperimentsReader; null is the status quo.
const arm = await this.experiments.expose('bee_pilot', flagContextOf(actor));
if (arm === 'bee') return this.beeProposals(actor);
```

**The surface flag is the cohort gate**: an experiment never widens its flag, so the Bee pilot's
invite list and countries are `bee_pilot`'s `beta` cohort and `countries`. Arms and goal are
frozen once an experiment starts; audience and traffic stay editable (they decide who is in, not
which arm). Every failure answers `null`, and an exposure that cannot be recorded answers `null`
too — an arm shown and not counted would bias the results.

## Known and deferred

- **The catalogue is closed.** `/admin/flags` sets a catalogued flag's state; it does not create
  keys. A flag ships with the code that reads it, and an uncatalogued key is a 400.
- **`FlagContext` is mostly unpopulated.** `userId`/`userType` arrive with P10, `planId` with P14,
  `country`/`city` with P15. `flag-context.ts` already reads the shape those prompts attach, so a
  country-targeted flag starts working when geo lands.
- **`gates` is derived, not stated.** PDD §6 calls `flags.isOn` with a `FeatureKey`; `FLAG-1` names
  flags in another vocabulary. See PRD §12 question 12 and ADR-015.
- **Experiments are built (TASK-105a, ADR-160)** — see the section below; P08's stub was reshaped
  by `1789010500000-Experiments`.
- **`AdminGuard` grants nothing** until P13, exactly as in `config`. `actorId()` in the admin
  controller returns `null` for the same reason.

## P105b additions

- `FlagsService.update(key, mutate, actorId)` — a read-modify-write of one record under the row lock, validated
  and audited like `set` (which now delegates to it). Bee's cohort manager writes `bee_pilot`'s invite list and
  countries through it, so two invites sent at once both survive.
- `FlagCohortsDataRightsContributor` (`flag_cohorts`) — erasure takes the account out of every flag's
  `targeting.cohort` (`removeFromCohorts`); the export lists the flags that name it.
