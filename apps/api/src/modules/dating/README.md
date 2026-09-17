# `dating` module

**PRD areas:** `DATE-*` · **Opened by:** P65 · TASK-065 (`DATE-2`) · **Source of truth:** PDD §4, §10 · ADR-073

Swipe feed (P66), candidate ranking (**here**), matching rules (P67), Liked You, Notes, SuperSwipe,
Spotlight, Discover (P68), Snooze and Incognito (P71).

## What P65 built

```
dating.module.ts                    api-core + api-worker: the engine, the filters, the controllers, erasure
dating-index.module.ts              the indexer: the `people` document source and the visibility registry
dating-preferences.module.ts        the one table, shared by both
index/people-search.contributor.ts  claims `people` in SearchDocumentRegistry, over DATING_PROFILES
index/people-document.builder.ts    pure: facts + preferences + visibility + fast_track → SearchDocument | null
index/candidate-visibility.registry.ts   P71's Snooze and Incognito register `hiddenAmong`; a throw hides
candidates/people-query.builder.ts  pure: hard / basic / advanced+ethnicity layers → an OpenSearch body
candidates/candidate-engine.service.ts   Date Mode → exclusions → cache → retrieve → rank → relax → page
candidates/candidate-cache.ts       dating_candidates:{viewer}:{seed}:{fingerprint}, every method swallows
candidates/candidate-exclusion.registry.ts   P66's passes and P67's matches register; a throw fails the page
candidates/incoming-likes.port.ts   INCOMING_LIKES — the `likedYou` term; NoIncomingLikes until P66
preferences/                        dating_preferences (entity, store), the filters service and its controller
```

## The rules, in one place each

- **What enters the index** is decided by `DATING_PROFILES` (public answers, plus the birthdate and the
  seeking answer) and by `toPeopleDocument` (Date Mode off with `dating.mode_off_effects.hiddenFromCandidates`
  deletes; a visibility contributor hides).
- **What a query asks** is `buildPeopleQuery`. The hard layer is never relaxed. Distance always bounds
  retrieval (`search.default_radius_km`, `search.max_radius_km`).
- **How a pool is ordered** is `rankCandidates` in `@jeiger/contracts`, on `dating.weights`, under
  `candidateSeed(viewerId, utcDay)`. Deterministic per viewer per day; the cache is a convenience.
- **Which filters are premium** is `profile_fields.premium` (the nine §15 fields seeded); `ethnicity` is
  `filters.ethnicity`, confined by an `eligibility_rules` row. Both are asked through `can()` — on the
  advanced route as a refusal, at read time as a degradation.
- **Who may never be shown** is `SOCIAL_GRAPH.blockedIdsFor` plus `CandidateExclusionRegistry`, applied to
  the query and again to the cached page.

## Boundary rules (CLAUDE.md, Backend)

- Everything lives under this folder. Other modules reach it through an exported service interface or a
  domain event; they never import its store and never read `dating_preferences`.
- This module reads no other module's table: `profiles`, `profile_field_values` and `user_badges` come through
  `DATING_PROFILES`; the catalogue through `ProfileFieldService`; blocks through `SOCIAL_GRAPH`; the index
  through `PEOPLE_INDEX`.
- Every mutating endpoint carries `@Requires('<feature.key>')` or is a documented self-service waiver, and
  emits a domain event (`dating.preferences_updated`).
- Product rules are config rows — `dating.weights`, `dating.candidate_pool_size`,
  `dating.candidate_cache_seconds` — never constants here.
