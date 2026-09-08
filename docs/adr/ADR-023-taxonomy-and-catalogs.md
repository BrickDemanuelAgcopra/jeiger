# ADR-023 — The category hierarchy, the topic merge, per-category eligibility and the content catalogs

**Status:** Accepted · **Date:** 2026-09-08 · **Prompt:** P16 · TASK-016
**Requirements:** `TAX-1` (category/subcategory hierarchy for businesses, groups, events and products with icons, SEO slugs, synonyms), `TAX-2` (topics, event max 5, trending, merge and disable tools), `TAX-3` (`categories → attribute_groups → attributes → options` mapped to search filters), `TAX-4` (per-category feature eligibility), `PROF-3` (catalog-driven profile fields)
**Refs:** PRD §12 · PDD §4 (`taxonomy`, `profile`), §5.2 `profile_fields`, §6 step 3 · Feature map §2, §3, §35, §38, §40 · CLAUDE.md (Backend, Data, Testing) · Extends [ADR-014](ADR-014-central-settings.md), [ADR-020](ADR-020-rbac-and-impersonation.md), [ADR-021](ADR-021-entitlements-and-quotas.md), [ADR-022](ADR-022-geo-hierarchy-and-providers.md)

---

## Context

Feature map §3 is five rows and feature map §2 is twenty. Between them they name
four kinds of category, one number for topics ("event max 5") and none for
groups, eleven attribute families with no attributes in them, thirty profile
fields with four stated limits and no option lists, nine content catalogs with
no items, and five capabilities a category can gate. PDD §5.2 gives
`profile_fields` seven columns; the P16 prompt asks for ten.

Three facts shaped the decisions below.

**PDD §6 step 3 had a registry with one contributor and a comment naming the
second.** `ModeEligibilityRegistry` (P11) held Date Mode; its header quotes PDD
§6's own comment — _"Date Mode on? category venue-capable?"_ — and the second
half had nowhere to live until `categories` existed.

**Everything from P19 onward takes a `category_id`.** Businesses (P19), products
(P20), the search index and its filter panel (P21), groups (P42) and events
(P43) are all filed under this hierarchy, and P18's `profile_field_values` is
keyed by `profile_fields`. None of them can start before the vocabulary does.

**Most of what these requirements describe is content, not code.** "Amenities"
is a requirement; "Outdoor seating" is product copy. "Profile prompts (max 3)"
is a requirement; "What's your ideal Sunday?" is copy. The line between the two
is where most of this ADR's decisions sit.

---

## Decision

### 1. One category table with a `kind`, not four tables

`TAX-1` files businesses, groups, events and products under one hierarchy, so
`categories.kind` is a column. Four tables would give four sets of slug rules,
four tree walks and four consoles for one concept.

A child always shares its parent's kind, enforced by a trigger rather than by
the application, because the rule reads another row. A subtree that changed kind
would vanish from every consumer that filters by kind — silently, since nothing
would error. The same trigger refuses a cycle, bounded at twenty levels; unlike
`locations`, whose ranked tiers make a cycle arithmetically impossible, a
category tree is homogeneous and has to be walked.

`(kind, parent_id, slug)` is unique with `NULLS NOT DISTINCT`, so two roots of
one kind cannot share a slug and `business/food` and `product/food` can both
exist — they are different URL spaces.

**The API offers no re-parent and no change-kind.** Both silently re-file
everything underneath. Moving a category is a delete and a create, which is a
decision somebody makes on purpose.

### 2. A merged topic is not a deleted topic

`TAX-2` asks for a merge tool and the P16 prompt states the property it must
have: preserving references. Only one of the two ways to fold one topic into
another keeps that promise.

A merge re-points `topic_assignments.topic_id` at the target with
`ON CONFLICT DO NOTHING`, deletes the source's rows, and leaves the source as a
`merged` row carrying `merged_into_id`. A stored id therefore always resolves —
through one hop when it has to — and `TopicService.resolve()` is the one method
that hop lives in. A CHECK ties `status = 'merged'` to `merged_into_id` in both
directions, so the property cannot be broken by a write that skipped the
service.

**The de-duplication is counted and reported.** An entity carrying both topics
ends up with one row; `TopicMergeResult` says how many moved and how many were
already there, because "we silently dropped four of your references" is exactly
what a merge tool must not do quietly.

There is no `DELETE /admin/topics/:id`. `status: 'disabled'` stops a topic being
offered and the merge folds two into one; a delete would be the single operation
that loses what the merge exists to preserve.

### 3. `filterMapping` is the attribute's stored contract with search

`TAX-3` says the attribute schema is "mapped to search filters", so the mapping
is a column rather than a convention: P21 reads `field` and `kind` to build a
query clause, and `null` means the filter panel does not offer the attribute.
Deriving the index field from the attribute key would work right up to the first
attribute that has to be indexed under a name it does not have.

A filter kind must suit the attribute type — `terms` for a select, `range` for a
number, `boolean` for a boolean, and nothing at all for free text.
`AttributeWriteSchema` refuses a mismatch when the payload states both halves;
`AttributeService` re-checks the merged attribute, which is the only place the
_stored_ type is known and is the case a console actually produces.

An attribute key is unique platform-wide rather than per group: the mapping's
`field` and every business's stored answer are keyed by it, and two groups
owning `wifi` would make "which wifi?" a question the indexer cannot answer. An
_option_ key is unique per attribute, because an option is only ever read in the
context of one.

### 4. `category_feature_eligibility` reads exactly like `geo_feature_rules`

`TAX-4` is PDD §6 step 3's second example, and it is deliberately the same shape
as ADR-022's step 2 rules:

- **No rule for a key means eligible**, so the table ships empty and the
  migration that created it changes no `can()` answer.
- **The most specific category on the path wins**, so `false` on _Food & Drink_
  plus `true` on _Restaurants_ reads as "not for food businesses except
  restaurants", off two rows an operator can see.
- **Any `enabled` rule makes the key an allow-list**, so "reservations are for
  these four category trees" is four rows rather than two hundred exclusions.
- **An empty path is refused** whenever the key has any rule at all.

Two things differ from the geo rules and both are deliberate. A caller may hold
several categories, and **any one qualifying category is enough** — the reading
PDD §6 step 5 already takes for gating permissions. And the rule may only name
the five capabilities `TAX-4` lists (`raq`, `reservations`, `portfolio`,
`receptionist`, `venue.book`), narrowed from `FEATURE_KEYS` at the boundary: a
category has an opinion about what kind of business it is, not about whether
somebody's plan includes unlimited likes.

**`categoryIds` reaches `can()` as a server-attached request field**, exactly as
`request.geo` does — never a query parameter. A caller who could name their own
category could unlock a category-gated capability by claiming to be a
restaurant. P19 attaches it once it has a listing to look up; until then the
field is absent, which the empty table makes harmless and which becomes a
refusal the moment a rule exists.

`ModeEligibilityHook.eligible` now takes `(featureKey, context)`, as
`GeoEligibilityHook` already did: a hook claiming five keys has to answer per
key, because a rule is written per capability.

### 5. `profile_fields` lives in `modules/profile`

PDD §4 gives the `profile` row "field catalog" in words, CLAUDE.md says one
module per PDD §4 row, and `modules/profile/README.md` recorded in P11 that P18
extends _this_ module with `profile_fields`. P18 then owns `profile_field_values`
and validates it against the catalogue inside one folder rather than across a
module boundary. Feature map §3's "Profile field catalog manager" is an admin
_console_, which lands at `/admin/profile-fields` regardless of which module
serves it.

The content catalogs go the other way, to `modules/taxonomy`, because PDD §4's
taxonomy row names them outright: "catalogs (prompts, interests, Opening Moves)".
They are **one table with a closed discriminator** rather than nine tables: every
one of them is an ordered list of localised labels an administrator curates, and
nine identical schemas would be nine migrations, nine services and nine consoles
for one concept. Localisation is a row per key per locale, so adding a language
never alters the table, and a lookup falls back **one level** to
`notification.default_locale` — a second key for "what language do we write in"
would be a second answer waiting to disagree.

### 6. What is seeded, and what is deliberately not

| Seeded                                                                      | Not seeded                               |
| --------------------------------------------------------------------------- | ---------------------------------------- |
| The eleven attribute families `TAX-3` enumerates                            | Their attributes and options             |
| The thirty profile fields feature map §2 names, with `PROF-2`'s four limits | Their option lists                       |
| —                                                                           | Every content catalogue item             |
| —                                                                           | Every category and topic                 |
| —                                                                           | Every `category_feature_eligibility` row |

The rule is one line: **a requirement that enumerates something is seeded; copy
is not.** "Amenities" is in `TAX-3`; "Outdoor seating" is in nobody's document.
There is no canonical list of genders, drinking habits or ethnicities in the
PRD, the PDD or the feature map, and inventing one would ship a product — and,
for several of those fields, a legal — decision as behaviour. It is the posture
`notification_templates` takes, where the keys are catalogued and the copy is
written through the admin console.

`premium` ships **false on every field**, on the `entitlements` precedent (PRD
§12 question 33): which fields cost money to filter on is a pricing decision, and
a catalogue that guessed would be a price nobody agreed. `required` ships true on
exactly one field — `birthdate`, because age gating is enforced server-side
(CLAUDE.md) and `can()` step 2 reads the age it establishes.

`filterable` is **derived rather than chosen**: a structured answer (date,
number, single- or multi-select) can be filtered on and free text, a prompt
answer and a third-party list cannot. `recSignal` marks the fields that express
taste or intent — what two people can have in common — and is deliberately false
for every demographic one. **Ethnicity is filterable and is not a recommendation
signal**: the feature map offers it as a field, and silently ranking candidates
on a protected characteristic is not something any document asks for and is not
something to arrive at by default.

### 7. Region rules fail closed in both directions, and they differ

`PROF-3`'s "region availability" is three lists — `hiddenIn`, `visibleOnlyIn`,
`requiredIn` — and `resolveProfileFieldForCountry` is the one place they are
applied, shared by the API and (from P18) the value validator.

Both unknowns fail closed, and they fail closed _differently_ because the rules
protect different things:

- **A field with a `visibleOnlyIn` list is hidden from a caller whose country
  the request could not establish.** Several of the fields these rules will be
  written for — ethnicity above all — are ones a jurisdiction may forbid
  collecting, and showing the form because geolocation was briefly unavailable
  is the failure that cannot be undone once the answer is stored.
- **A field with any `requiredIn` entry is required of a caller with no
  country.** Feature map §2 describes the Opening Moves rule as regulatory
  ("geo-regulatory rules"); the cost of being wrong is one extra prompt on a
  profile, and the cost the other way is an obligation waived by an outage.

A hidden field is **omitted from the response, not flagged**, for the same
reason: a client that received it would have to be trusted to leave it out.

### 8. Two permission pairs, not one

`permission.taxonomy.read/edit` covers categories, topics, attributes and
category eligibility; `permission.catalog.read/edit` covers the profile field
catalogue and the content catalogs. Feature map §40 puts them under different
consoles — "Businesses ▸ Categories/Attributes" against "Profiles ▸ Field
Catalog / Prompts & Opening Moves" — and the copy in the second is product
writing, which is a content desk's job rather than a taxonomy one.

Unlike `permission.location.*` and `permission.eligibility.*`, the taxonomy pair
is _not_ split further: a category, its attributes, its topics and what it is
eligible for are one desk's work and one screen, and separating them would
produce a role that can add a category but not the attributes that make it
usable. None of feature map §38's sixteen internal roles is a taxonomy desk, so
all four are held by the Super Admin alone, with the read halves reaching the
derived Read-only Auditor.

### 9. Five `taxonomy.*` config keys

| Key                                 | Default | Source                                                 |
| ----------------------------------- | ------- | ------------------------------------------------------ |
| `taxonomy.max_topics_per_event`     | 5       | `TAX-2`, stated outright                               |
| `taxonomy.max_topics_per_group`     | 10      | working default — §3 says "group topics" and no number |
| `taxonomy.trending_window_days`     | 7       | working default                                        |
| `taxonomy.trending_min_assignments` | 3       | working default                                        |
| `taxonomy.trending_limit`           | 20      | working default                                        |

Trending is **counted from `topic_assignments`** rather than stored in a
`usage_count` column: a count kept correct by every writer, including the merge,
is a count that is eventually wrong, and a wrong count is worse than a cheap
query.

The limit is checked on the **resolved** topic set — after merges are followed
and duplicates dropped — because a client holding a pre-merge id would otherwise
be refused a set that is within the limit. `TopicAssignDto`'s `@ArrayMaxSize(50)`
is what bounds the resolution work.

---

## Consequences

- **A fresh installation has no categories, no topics and no catalogue items.**
  Every consumer endpoint answers `[]`, and `category_feature_eligibility` being
  empty means every `@Requires('raq' | 'reservations' | 'portfolio' |
'receptionist' | 'venue.book')` behaves exactly as it did before P16. That is
  the reversible direction, and a test asserts it.
- **`profile_fields` arrives with thirty rows and no answers to offer.** A
  profile form renders thirty fields whose option lists an administrator has yet
  to write. The alternative was inventing them.
- **P19 has one thing to add that P16 could not.** `request.categoryIds` is
  attached by whichever module owns the subject of a request; until it is, a
  category rule refuses every caller for the key it names. That is the correct
  posture and it is also a trap worth stating: **writing the first
  `category_feature_eligibility` row before P19 lands will refuse the capability
  to everybody.**
- **`ModeEligibilityHook` changed shape**, so any hook written against the old
  one-argument signature will not compile. There is exactly one, and it is
  updated.
- **Every taxonomy write publishes `taxonomy.updated`**, one name with
  `subject.type` naming the table. P21's indexer and P28's cached navigation are
  the intended consumers; a failed publish is logged and never thrown, because
  the change is already committed.
- **`src/modules/taxonomy/**` leaves the coverage exclusion list**, as the
  comment there instructs.
- **No new dependency.** `pnpm -r outdated` reported four upgrades at session
  start, all in the two UI packages; they are a `chore` commit of their own.

---

## PRD §12 questions this answers

| #   | Question                                                                                       | Working default                                                                                                                                               |
| --- | ---------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| 40  | Feature map §3 says "group topics" and "trending config" and gives no numbers.                 | `taxonomy.max_topics_per_group = 10` (twice the event limit) and a 7-day window with a floor of 3 and a cap of 20.                                            |
| 41  | Neither the PRD, the PDD nor the feature map enumerates a single option, prompt or reason.     | **Nothing is seeded.** The catalogue of catalogues is code; the items are administrator content, like notification copy.                                      |
| 42  | Feature map §2 says Opening Moves are "mandatory in CA" without saying which `CA`.             | Read as ISO-3166-1 alpha-2 — **Canada** — because that is the only alphabet `region_rules_json` speaks. One config-free row to change if it meant California. |
| 43  | `PROF-3` asks for `premium` and `required` flags and no document says which fields carry them. | `premium` false everywhere and `required` true on `birthdate` alone, on the `entitlements` precedent (question 33).                                           |

---

## References

- PRD `TAX-1`..`TAX-4`, `PROF-2`, `PROF-3`, §12 questions 40–43
- PDD §4 (`taxonomy`, `profile`), §5.2 (`profile_fields`), §6 (step 3)
- Feature map §2, §3, §35, §38, §40
- [`apps/api/src/modules/taxonomy/README.md`](../../apps/api/src/modules/taxonomy/README.md)
- [`apps/api/src/modules/profile/README.md`](../../apps/api/src/modules/profile/README.md)
- [ADR-022](ADR-022-geo-hierarchy-and-providers.md) — the step-2 rules this deliberately mirrors
- PostgreSQL: `NULLS NOT DISTINCT` (15+), `INSERT … ON CONFLICT DO NOTHING … RETURNING`
