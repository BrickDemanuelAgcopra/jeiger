# ADR-073 — The dating candidate engine: a document built over another module's facts, an index that is maintained but never searched, filters whose tier is data, and a ranking that is a function of a seed

**Status** Accepted · 2026-09-17 · P65 · TASK-065
**References** PRD DATE-2 · PROF-2 · PROF-3 · PROF-5 · AUTH-5 · AUTH-7 · PLAN-2 · PDD §5.1 (`people_index`) ·
PDD §10 · PDD §11 · PDD §21 (`dating.weights`, `dating.candidate_pool_size`, `dating.candidate_cache_seconds`,
`search.index_rules`) · Feature map §15 · §29 · §38 · ADR-023 (the profile catalogue) · ADR-025 (privacy) ·
ADR-028 (search indexing) · ADR-030 (the masonry ordering) · ADR-031 (blocks) · PRD §12 q7, q43, q365–q371

## Context

PDD §10 gives the whole design in one line: _OpenSearch `people_index` query with geo radius, hard filters
(age, gender, verified, Date Mode on, not blocked/passed/matched) → top-K → ranking service applies weighted
scoring (`dating.weights`), Premium+ priority and fast-track likes → Redis-cached page._ Feature map §15
adds the filter tiers — basic (age, distance, gender, verified, languages, similar interests),
advanced/premium (height, exercise, education, religion, politics, drinking, smoking, children, intentions),
ethnicity (US/CA), "show others if I run out".

Everything around the module had been built to receive it: the index name and mapping (P21), an unclaimed
`people` slot in `SearchDocumentRegistry`, a CDC subscription on `profile.updated`, `SOCIAL_GRAPH.blockedIdsFor`
with dating named as its caller, `filters.advanced` catalogued and deferred by `SearchController` to "DATE-2's
people search", `fast_track` catalogued and unused, `dating.weights` catalogued with no default, and
`profile_fields.premium` false on every row pending "the premium set" (q43).

Four things the documents do not settle: who turns a profile into a document when `profiles` and
`profile_field_values` belong to another module; how an index that must not answer a public keyword search is
kept current by the same indexer as the four that must; what the weights are and what "Premium+ priority"
means without naming a plan; and what enters an index that stores answers whose owners chose a visibility.

## Decisions

### 1. `search.index_rules.people` is a maintenance switch, and `/search` can never return people

The row shipped `false`, and both the CDC consumer and `ReindexService` skip a disabled index — so a `people`
source, once registered, would never have been maintained. Turning the row on would have made
`GET /search?types=people` answer with dating profiles.

The two meanings are separated. `PUBLIC_SEARCH_TYPES` (`@jeiger/contracts`) is the four directory types, and
`SearchService.enabledTypes` intersects with it before reading the rule: a dating profile is kept out of a
keyword search _in code_, not by a config row an administrator could flip. The rule's `people` cell now says
whether the indexer maintains the candidate index at all, and ships `true`. A `people` document is read
through one port, `PEOPLE_INDEX` (`{ search(body) }` bound to that index), exported by `SearchModule` for
`modules/dating` alone.

A default reaches a fresh database only: the row is seeded `ON CONFLICT DO NOTHING`, so every database
seeded before P65 still said `false` — the first local `search:reindex people` answered "skipped — disabled".
Migration `1789003900000-MaintainPeopleIndex` flips the cell on the global row **where no administrator has
touched it** (`updated_by IS NULL`), the rule the premium-field flip follows; an administrator who turned an
index off keeps it off, and `ConfigStore`'s Redis entry heals within `CONFIG_CACHE_TTL_SECONDS`.

### 2. Dating owns the document; profile answers the facts

`PeopleSearchContributor` (in `modules/dating`) registers `index: 'people'` exactly as `GroupSearchContributor`
registers `group`. Its rows are not its own, so it reads them through a new narrow port on `ProfileModule`,
**`DATING_PROFILES`**: `candidateFactsOf(ids)` (Date Mode, display name, home-location centroid and country,
the last write, verification from `user_badges`, and the answers), `viewerFactsOf(id)` (the viewer's own five
facts, whatever their visibility), `scanDatingEnabled(cursor, size)` (the reindex walk). Unlike
`PROFILE_ATTRIBUTES`, it **throws** on a failed read: a document built from a hollow read would match
nothing, or everything, and the indexer redelivers a thrown load.

What the dating module adds is what it owns: the person's own filters (`dating_preferences`), the
`CandidateVisibilityRegistry` P71's Snooze and Incognito register into, and the answer to `fast_track`.

### 3. Every answer rides `attributes.*` under its own key; only public answers enter, with two named exceptions

The people index has the same strict mapping as the directory indexes, so a profile-field answer is written
under `attributes.terms.<key>` (option keys), `attributes.number.<key>` or `attributes.bool.<key>` — PDD §11's
"admin-added attributes become filterable without code changes", applied to the profile catalogue. The
engine's own five leaves are `PEOPLE_FIELDS` in contracts: `birth_days` (the birthdate as days since the epoch,
so an age filter is a range computed at query time and is exact on the birthday — a stored age would drift),
`seeking`, `pref_age_min`, `pref_age_max`, `priority`.

An answer enters only when its owner made it **public** (`PROF-5`) — filtered in SQL, in the port — except two
that are filter _inputs_ rather than displayed values: the birthdate (the age gate; nobody can opt out of being
an adult) and `who_i_want_to_date` (the candidate's own seeking, which the mutual-fit clause compares the viewer
against). Both are named once, in `PEOPLE_FILTER_INPUT_FIELD_KEYS`. A sensitive field therefore enters only when
its owner made it public, and a hidden answer cannot be found by filtering on it.

**`null` deletes; `searchable: false` hides.** Date Mode off with `dating.mode_off_effects.hiddenFromCandidates`
deletes the document — the person has left the pool. A visibility contributor (Snooze, Incognito) hides it — the
person is still a dater and their document waits for their return, the case `SearchDocument.searchable` was
written for. A contributor that throws hides everyone it was asked about.

### 4. Retrieval is nearest-K under three filter layers, and exclusions are applied twice

`buildPeopleQuery` is pure. **Hard** filters are never relaxed: `searchable`, the type, the distance bound
(a pool has to be bounded; the default is `search.default_radius_km`, the ceiling `search.max_radius_km`),
not the viewer or anybody excluded, the viewer's `who_i_want_to_date` against the candidate's `gender`, and
the two mutual-fit clauses — the candidate's `seeking` admits the viewer's gender or is unset, and the
candidate's own age band admits the viewer's age or is unset. A viewer whose age is unknown is admitted only
by candidates with no band: an unanswerable gate refuses. **Basic** filters are the `dating_preferences`
columns; **advanced** and **ethnicity** filters are `terms`/`range` clauses on the field's leaf, handed over only
when `can()` allows them. "Show others if I run out" is a second query with the hard layer alone, excluding what
the first found, ranked separately and appended with `relaxed: true`. No extra numbers were invented for it.

Blocks (`SOCIAL_GRAPH`) and what P66/P67 register into `CandidateExclusionRegistry` go into the query's
`must_not` _and_ are filtered out of the cached page on every read, so a block placed a minute ago takes effect
without a `SCAN` over the cache. A failing exclusion source **fails the page** (503): showing somebody their
blocker cannot be taken back.

### 5. The premium tier is the catalogue's `premium` flag; ethnicity is its own key

Feature map §15's nine advanced fields are seeded `premium: true` (`PREMIUM_FILTER_FIELD_KEYS`) — that row
_is_ the pricing decision q43 was waiting for, written down — and the migration flips rows no administrator
has touched. What is an advanced filter is therefore data an administrator can move. `PUT /me/dating/filters/advanced`
carries `@Requires('filters.advanced')`, so a Free account meets a 403 `{ reason: 'plan' }` before any body is
read; the basic route beside it is a self-service preference with no catalogued key (a plan that could withhold
a distance would be selling the feed) and is waived as such. At read time the engine re-asks both keys and
**drops** a tier the viewer no longer holds rather than refusing: the candidate route is a read.

`filters.ethnicity` is a new consumer feature key: §15 lists the filter beside the tier with its own region.
The region is one `eligibility_rules` `allow` row for `US, CA` (an allow row turns the key into an allow-list;
a caller with no country is refused — AUTH-7's semantics), and the plan is a matrix cell. Both tables ship
empty, so the filter ships **closed**; the two admin writes open it, and the integration suite proves the rule
with the three probes (inside, outside, no country).

Gender is not a second preference: it is the profile's own `who_i_want_to_date` answer, read through the port
and shown on the filters screen as `seeking`.

### 6. Ranking is a pure contracts function of the pool, the weights and a seed

`rankCandidates(pool, weights, seed, viewer)`: `score = Σ w_t · term_t` over six terms — `priority`
(`fast_track`), `likedYou` (P66's incoming likes; `NoIncomingLikes` until then), `proximity` and `recency`
(min–max normalised inside the pool, so no half-life or radius constant had to be invented), `sharedInterests`
(the share of the viewer's interests the candidate lists), `verified`. Ties break on an FNV-1a hash of
`seed:userId`, then the id — a total order. The seed is `utcDay:viewerId`: nothing to mint, nothing to store, a
lost cache costs one recomputation of the _same_ page, and a cursor carries its seed so paging across midnight
keeps its ordering. Property tests: a permutation, deterministic, a weight moves its holders in one direction.

`dating.weights` gains a closed schema and the shipped default `{ priority: 1, likedYou: 1, proximity: 0,
recency: 0, sharedInterests: 0, verified: 0 }` — the two terms PDD §10 _names_ at one, the four levers inert —
the argument ADR-030 made for `feed.masonry_weights`. It leaves `CONFIG_KEYS_WITHOUT_DEFAULT`; q7 narrows.

"Premium+ priority" is `fast_track` — feature map §29's only matching key, and the phrase the documents always
pair with "fast-track likes" — asked through `can()` at index time with the candidate's home country, and kept
fresh by the CDC consumer reindexing on `subscription.changed`. Every such decision is recorded on the PDD §17
deny-reason panel: a reindex of a thousand daters emits a thousand `fast_track` decisions, and an operator
reading the panel after a reindex should expect them.

### 7. The cache is the masonry shape, keyed by everything that decides the order

`dating_candidates:{viewer}:{seed}:{fingerprint}` holds the whole ranked sequence (`RedisKeyValue`, versioned
JSON, `dating.candidate_cache_seconds`); the fingerprint is a digest of the effective filters, the distance,
the pool size, the day and the weights, so a changed preference is a different key. Every method swallows.
Two working defaults are recorded: `dating.candidate_pool_size = 500` (PDD §10 says "top-K" and no K) and
`dating.candidate_cache_seconds = 300` (`feed.order_cache_seconds`' value).

### 8. Three account-scoped events reach the index, and a preference save is one of them

`user.mode_changed` (filtered to `mode: 'dating'`), `subscription.changed` and the new
`dating.preferences_updated` are routed by `SearchCdcConsumer` to `people` with the account as the subject,
reading it from the subject or the payload as `SubscriptionChangedListener` does. The preference event exists
because PDD §14 requires a domain event from every mutating endpoint and because the person's own age band and
seeking answer are on their document; its payload is `{ userId }` and nothing else.

### 9. Two modules, so the indexer can boot

`DatingIndexModule` (the contributor, the visibility registry) is what the indexer imports; `DatingModule` (the
engine, the controllers, the filters, the cache, the exclusion registry, `INCOMING_LIKES`, the data-rights
contributor) is what `api-core` serves and `api-worker` needs for an erasure. They share
`DatingPreferencesModule`. The indexer has no `SocialModule`, and an engine that injected `SOCIAL_GRAPH` there
would leave the process unable to boot for want of a block list it would never read — the `EventJobsModule`
split, in the other direction.

## Consequences

- `people_index` is maintained by the same CDC consumer, reindex job and stale sweep as the directory indexes,
  and is unreachable through `/search` whatever any row says. `search.index_rules.people` off stops the
  engine's retrieval without a deploy.
- A candidate document holds only public answers plus the birthdate and the seeking answer; a filter on a hidden
  field matches nobody who hid it. The birthdate is stored as days in the index, the way `profile_field_values`
  stores it in the database.
- Which fields are premium filters is a catalogue flag an administrator can change; the nine §15 names ship
  priced. Three of them (`religion`, `political_views`, and `ethnicity` beside them) are sensitive fields hidden
  by default, so those filters match only people who made the answer public.
- The ethnicity filter ships closed until an administrator writes the `eligibility_rules` row and the matrix cell.
- `gender` and `who_i_want_to_date` are two inline option lists an administrator writes; the mutual-fit clause
  compares their keys, so the lists must use the same keys or the clause matches nobody (q370).
- Distance is not mutual: a candidate's own `distanceKm` is not applied against the viewer (a per-document radius
  needs a script query). Recorded as open (q371).
- A reindex emits one `fast_track` decision per document on the deny-reason panel.
- The ordering is deterministic per viewer per day; a Redis outage costs recomputation, never a different page.
- Nothing swipes, likes or matches yet: `INCOMING_LIKES` answers nobody and both registries ship empty. P66
  binds the likes and registers passes; P67 registers matches; P71 registers Snooze and Incognito.

## References

- `packages/contracts/src/dating.ts` — the ranking, the birth-day arithmetic, `PEOPLE_FIELDS`, the wire shapes.
- `apps/api/src/modules/profile/directory/dating-profiles.{port,service}.ts` — `DATING_PROFILES`.
- `apps/api/src/modules/search/query/people-index.{port,service}.ts` — `PEOPLE_INDEX`;
  `search.service.ts` (`PUBLIC_SEARCH_TYPES`); `cdc/search-cdc.consumer.ts` (the three account routes).
- `apps/api/src/modules/dating/**` — the contributor, the builder, the query, the engine, the filters, the cache,
  the two registries, the two modules.
- `apps/api/src/migrations/1789003800000-CreateDatingPreferences.ts`.
- `apps/api/test/integration/dating-candidates.integration.test.ts` — the filter combinations on OpenSearch,
  determinism, the real matrix's `plan` denial, the ethnicity rule's three probes.
