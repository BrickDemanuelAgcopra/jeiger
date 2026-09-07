# ADR-015 — Feature flags: the flag ↔ feature-key mapping, and the rules the four states obey

- **Status:** Accepted
- **Date:** 2026-09-07
- **Task:** P08 · TASK-008
- **Refs:** PRD `FLAG-1` · PDD §5.2 (`feature_flags`), §6 step 1, §19 · Feature map §37 · ADR-009 and ADR-014 (working-defaults precedent) · CLAUDE.md (Backend, Security, Absolute prohibitions)

## Context

`FLAG-1` and feature map §37 give the vocabulary — four states, nine targeting dimensions, twenty example
keys — and nothing else. Three questions have to be answered before a line of the module can be written, and
none of them is answered anywhere in the design documents.

**1. What does `flags.isOn(key, ctx)` take?** PDD §6's pipeline opens with

```ts
if (!flags.isOn(key, ctx)) return deny('flag');
```

where `key` is the `FeatureKey` the guard was decorated with — `event.create.date`. But `FLAG-1` names flags
in a different vocabulary: `date_events`. The two lists overlap in meaning and share no names, and no
document maps one onto the other.

**2. How do the states and the targeting rule combine?** Feature map §37 puts "flag states: enabled /
disabled / beta / % rollout" and "targeting by country, city, …" in one row, with no statement of whether
targeting narrows an `enabled` flag, what a `beta` cohort is relative to a rollout, or — the question that
actually matters — what happens when a flag is restricted to a country and the caller's country is unknown.

**3. What is `ai_photo_feedback.US`?** Feature map §37's example list writes that key with a region suffix,
which would make the key space the product of every flag and every market.

## Decision

### 1. The mapping is a `gates` field on the catalogue, filled in only where the names correspond

Each entry in `FLAG_KEYS` (`packages/contracts/src/flag-keys.ts`) carries
`gates: readonly FeatureKey[]` — the entitlement keys that flag switches off — and
`FlagsService.allowsFeature(featureKey, ctx)` is what P14's `can()` step 1 calls. It is false when any gating
flag is off, and **true when no flag gates the key**, which is the common case: most capabilities are
governed by a plan alone.

`gates` is populated only where a flag and a feature key are unambiguously the same capability:

| Flag                | Gates               | Why it is unambiguous                                |
| ------------------- | ------------------- | ---------------------------------------------------- |
| `date_events`       | `event.create.date` | PDD §19 step 1 and PRD `FLAG-1` name them together   |
| `rps_challenge`     | `rps.challenge`     | same capability, same words                          |
| `gift_this`         | `gift.send`         | feature map §6's "Gift this" card action             |
| `hybrid_events`     | `event.hybrid`      | same capability, feature map §11                     |
| `member_dues`       | `group.dues`        | same capability, feature map §14                     |
| `travel_mode`       | `geo.travel_mode`   | same capability, feature map §4, §15                 |
| `ai_assistant`      | `ai.assistant`      | same capability, feature map §33                     |
| `menu_vision`       | `menu_vision`       | identical key                                        |
| `ai_photo_feedback` | `photo.insights`    | PRD `PROF-4` groups them; §29 grants the entitlement |

The other eleven get `gates: []`. `masonry_home_v2` gates the home _feed_, not the `masonry.featured.buy`
entitlement a business is sold; `qr_checkin` covers free RSVPs as well as `event.ticketing`; the rest —
`friends_enabled`, `event_reviews`, `opening_moves`, `suggest_a_date`, `bee_pilot`, `calls`,
`virtual_goods`, `talk_forum`, `fundraising` — govern capabilities that have no feature key at all.

Recorded as **PRD §12 question 12**, so a later prompt that discovers the intended mapping changes one file.

### 2. The state and targeting semantics, written down

| state      | on when                                                       |
| ---------- | ------------------------------------------------------------- |
| `disabled` | never                                                         |
| `enabled`  | targeting matches                                             |
| `beta`     | targeting matches **and** the caller is in `targeting.cohort` |
| `rollout`  | targeting matches **and** `bucket(userId, key) < rolloutPct`  |

Targeting is **AND across dimensions, OR within one**. An absent dimension constrains nothing.

The consequential rule: **a present dimension that the context cannot answer does not match.** A flag
restricted to `countries: ['US']` is off for a caller whose country is unknown. This is deny-by-default
(CLAUDE.md, Security) and it is the only safe reading — a regional restriction on a flag is usually there
for a legal reason (feature map §2's "Opening Moves … mandatory in CA", VER-1's mandatory-verification
regions), and treating "unknown" as "allowed" would hand the feature to every anonymous request.

`beta` and `rollout` are off for an anonymous caller for the same reason: there is no identity to place in a
cohort or to hash, and no identity is not a membership.

`cohort` is the `beta` state's audience, **not** a tenth targeting dimension. A flag at `rollout 25%` that
also carries a cohort rolls out to 25% of everyone; treating cohort as a filter would silently make every
cohorted flag invisible outside its cohort.

### 3. `ai_photo_feedback.US` is `ai_photo_feedback` plus `targeting.countries: ['US']`

The key is the capability; the region is targeting. A key per region cannot express a rollout ("10% of US
users"), multiplies on every new market, and would need a code change to enter one. This is what the
targeting column is for.

### 4. The catalogue is closed, and every flag ships off

`/admin/flags` sets a catalogued flag's **state**; it does not create keys, and an uncatalogued key is a 400.
The argument is the one `CONFIG_KEYS` makes: a flag no code reads is a manager entry that looks like it is doing something
and is not, and a typo would produce one silently. All twenty ship `disabled` — CLAUDE.md's "new capabilities
ship behind flags defaulting off", and PDD §19 step 1 literally.

### 5. Rollout is `sha256(userId + ':' + key)`, bucketed to 10 000

Deterministic (a user's answer does not change between two page loads), salted by the key (two flags at 10%
do not select the same tenth of the userbase), and monotonic in the percentage (PDD §19 walks
`masonry_home_v2` from 10% to 100%, and nobody who had the feature loses it). 0 and 100 are exact, not
approximate: a rollout dialled to 0 during an incident takes the feature from _every_ user.

### 6. Invalidation is a Redis `DEL`; `flag.updated` is for the other processes

The cache holds the **row**, keyed by flag key, in Redis. A write deletes exactly that entry, and because the
cache is shared rather than per-process that single delete is the whole cross-pod invalidation.

There is deliberately **no in-process cache**. `EventBusRegistry` groups consumers by owning class, so
replicas of one class share a consumer group and a `flag.updated` message reaches exactly one pod — a per-pod
memo invalidated by that event would leave every other pod serving a stale flag. `flag.updated` is still
published, for the consumers that genuinely live in another process: `apps/game`, `apps/web`'s
`revalidateTag`, and P89 analytics. It carries the key, state and percentage, never the rule.

### 7. `/flags/evaluate` returns booleans, and accepts only what the server cannot know

The response is `{ flags: Record<key, boolean> }` and structurally nothing else (`FlagEvaluationResponse`),
because targeting rules name plan ids, group ids and cohort _user ids_, and they describe unannounced
features. A client learns _that_ it may see something, never _why_.

Its input is `platform` and `device` alone. Country, city, plan, groups, networks and user type all decide
whether a gated feature is available, so taking them from the query string would be a way to ask for a gated
feature and be given it; they come from the request context instead (P10 identity, P14 entitlements, P15
geo). Platform and device are inherently client-reported and grant nothing on their own — every mutation
re-runs `can()` server-side.

## Consequences

- **P14** implements `can()` step 1 as `flags.allowsFeature(key, ctx)`; keys outside
  `FLAG_GATED_FEATURE_KEYS` skip the lookup entirely.
- **P10/P14/P15** each fill a field of `FlagContext`. `flag-context.ts` already reads the request shape they
  will attach, so a country-targeted flag starts working when geo lands, with no change here.
- **P31**'s admin console renders `FLAG_KEYS` with its `description`, `source` and `gates`, so an
  administrator can see what turning a flag off takes away.
- **P105** owns `experiments`: the table exists with an opaque `definition_json` and a nullable
  `flag_key` foreign key (`ON DELETE SET NULL` — losing an experiment's results because somebody tidied a
  flag would be worse than an orphan). There is no entity, because an entity nothing reads is dead code.
- **A new flag is a code change.** That is the intended cost: the catalogue entry and the code that reads it
  ship together.

## References

- `packages/contracts/src/flag-keys.ts`, `packages/contracts/src/flags.ts`
- `apps/api/src/modules/flags/` (`flag-evaluator.ts`, `rollout.ts`, `flags.service.ts`) and its `README.md`
- `apps/api/src/migrations/1789000100000-CreateFeatureFlagsAndExperiments.ts`
- PRD §12 question 12 and its §12.1 working-default row
