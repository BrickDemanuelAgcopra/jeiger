# `taxonomy` module

**PRD areas:** `TAX-1`, `TAX-2`, `TAX-3`, `TAX-4` · **Implemented by:** P16 · TASK-016 · **Source of truth:** PDD §4, §6 step 3, feature map §3, §35 · **Decision:** [ADR-023](../../../../../docs/adr/ADR-023-taxonomy-and-catalogs.md)

The vocabulary every other module files something under: the category
hierarchy, topics and their merge tool, the `categories → attribute_groups →
attributes → options` chain, per-category feature eligibility, and the nine
content catalogs. `profile_fields` is **not** here — PDD §4 gives that row to
`profile` and P16 implemented it there.

## What other modules use

Four services, all reachable without importing anything — the module is
`@Global()`, for the reason `ConfigModule`, `FlagsModule` and `GeoModule` are.

| Service            | For                                                                          |
| ------------------ | ---------------------------------------------------------------------------- |
| `CategoryService`  | the hierarchy, `ancestors()`, and which attribute families a category claims |
| `TopicService`     | assignment and its limits, `resolve()` through a merge, trending, the merge  |
| `AttributeService` | the `TAX-3` chain, served whole in three queries                             |
| `CatalogService`   | one content catalogue in one locale, with a single fallback                  |

`CategoryStore` and `CategoryEligibilityService` are **not** exported. A module
that could reach the store would write `categories` from outside this folder;
a module that could read `category_feature_eligibility` would end up branching
on a category inside itself, which is what CLAUDE.md's absolute prohibitions
forbid in those words. Those rows answer one question and they answer it
through `can()`.

## Six things worth knowing before changing anything here

**1. A child category shares its parent's kind, and a database trigger says
so.** `TAX-1` is one hierarchy over four kinds; a _Restaurants_ subtree that
acquired an `event` child would vanish from every consumer that filters by kind,
silently, because nothing would error. The same trigger refuses a cycle, bounded
at twenty levels — unlike `locations`, whose ranked tiers make a cycle
arithmetically impossible, a category tree is homogeneous and has to be walked.

**2. A merged topic is not a deleted topic.** `TAX-2`'s merge tool has to
preserve references, and a reference only survives if the row it points at does.
So a merge re-points `topic_assignments`, marks the source `merged` with a
`mergedIntoId`, and **reports** how many references moved and how many were
already on the target. `TopicService.resolve()` is the one hop; a CHECK ties the
status to the target in both directions, so a write that skipped the service
cannot break the property. There is no `DELETE /admin/topics/:id`, deliberately.

**3. `filterMapping` is the attribute's stored contract with search.** P21 reads
`field` and `kind`; `null` means the filter panel does not offer the attribute.
A filter kind must suit the type, checked twice — at the boundary when the
payload states both halves, and in the service against the _merged_ attribute,
which is the case a console actually produces.

**4. `category_feature_eligibility` reads exactly like `geo_feature_rules`.**
Same three semantics, same fail-closed posture, same "ships empty so the
migration changes nothing". Two differences and both are deliberate: a caller
holding several categories is eligible if **any one** of them is, and a rule may
only name the five capabilities `TAX-4` lists. Resolving the caller's category
path is **lazy**, so a fresh installation pays one Redis `GET` per gated action
and never queries `categories`.

**5. `request.categoryIds` is server-attached, and P19 is what attaches it.**
Until it does, a category rule refuses every caller for the key it names — which
is the correct posture and also a trap: **writing the first eligibility row
before P19 lands will refuse the capability to everybody.**

**6. The catalogues ship empty and that is the product decision.** No design
document enumerates a prompt, an interest, a quality or a report reason, and
seeding one would be writing product copy and shipping it as behaviour. The same
holds for attributes and options: `TAX-3` names the eleven _families_ and those
are seeded; "Outdoor seating" is in nobody's document.

## Layout

```
entities/            nine rows, one file each
categories/          CategoryStore (all the SQL) · CategoryService · /admin/categories
topics/              TopicService (limits, assignment, trending, the merge) · /admin/topics
attributes/          AttributeService (three levels) · /admin/attribute-groups, /attributes, /attribute-options
eligibility/         the TAX-4 rules, their cache, and the can() hook · /admin/category-eligibility
catalogs/            the nine curated lists · /admin/catalogs
seed/                the eleven attribute families TAX-3 enumerates
taxonomy.controller.ts   the consumer reads, all @Public(), all active-only
taxonomy.events.ts       the one `taxonomy.updated` publisher
```

## Configuration

Five `taxonomy.*` keys, catalogued in `packages/contracts/src/config-keys.ts`
with their sources. Only one of them — `taxonomy.max_topics_per_event = 5` — is
stated by a requirement; the other four are ADR-023 working defaults, which is
exactly why they are config rows.

## Boundary rules (CLAUDE.md, Backend)

- Everything lives under this folder; other modules reach it through the four
  exported services or through `taxonomy.updated` on the bus.
- Every mutating endpoint is administrative, carries `@AdminOnly()` **and** names
  its permission (`permission.taxonomy.*` or `permission.catalog.*`), and writes
  `admin_audit` inside its own transaction. `test/admin-routes.e2e.test.ts`
  sweeps the shipped router and fails one that forgot either.
- No consumer route here mutates anything, which is why none carries
  `@Requires()`.
- Product rules are `config` rows. The one thing that is a _constant_ is
  `MAX_CATEGORY_DEPTH = 20`: it is a guard against a corrupted chain rather than
  a setting, and one that could be raised to 10,000 would only make the failure
  slower.
