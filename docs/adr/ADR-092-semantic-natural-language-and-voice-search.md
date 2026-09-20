# ADR-092 — Semantic, natural-language and voice search, and the rebuild that can change a mapping

**Status** Accepted · 2026-09-20 · P83b · TASK-083b
**References** PRD `SRCH-2` (touching `SRCH-1`, `SRCH-3`, `SRCH-5`, `AI-1`, `AUTH-6`) ·
PDD §4 (`search`, `ai`), §5.1 OpenSearch, §11, §16, §21 · feature map §5 rows 2 and 3, §29, §38, §40 ·
ADR-004 (OpenSearch is every search index),
ADR-028 (the P21 search engine: analyzers, filters, the cursor, the sponsored slots),
ADR-034 (`AI_ENGINE`'s four gates; a prompt row carries its own `feature_key`),
ADR-073 (`people` is maintained and never searched),
ADR-091 §5 (an answer whose citations name nothing supplied is refused) ·
PRD §12 q64, q65, q67, q127, q564–q570

## Context

`SRCH-2` is one line — "Suggestions, trending, typo tolerance, synonyms; natural-language, voice and
semantic (vector) search" — and P21 shipped the second half of it. What was left is the whole of the first
half plus three surfaces that did not exist.

Three things earlier prompts had reserved for this one were already in place and **none of them worked**:

- `search.vector` has been a catalogued config row since P21, with a comment saying the dimension "is
  P83's". Turning it on changed the mapping the index _template_ would produce and nothing else, because
  neither a mapping nor an analyzer can be altered on a live index, and `ReindexService` deliberately does
  not swap an alias. Worse than inert: a `dynamic: 'strict'` mapping **rejects the whole document** when it
  carries a field the mapping lacks, so an indexer that started attaching embeddings to an old index would
  have stopped indexing every listing it touched.
- `AiEnginePort.embed` names P83 as its first caller — and demanded a `FeatureKey` that nothing could
  satisfy, because the indexer embeds with no account at all.
- PRD §12 question 127 records that the web search panel reads this browser's `localStorage` "because
  `SRCH-2` has no endpoint", and leaves "the suggestion and trending algorithms" open.

`AiEnginePort` had no `transcribe` at all above the adapter layer.

No document states a number. Not the blend, not `k`, not how deep a semantic scroll goes, not how many
people must have searched a phrase before it may be suggested to somebody else.

TASK-083 carried `QA-1`, `SRCH-2` and `SRCH-4` and is split into four by PRD id; this ADR is `SRCH-2`'s
alone. `SRCH-4`'s ranking weights and the discovery modules are TASK-083c's, and the surfaces are
TASK-083d's.

## Decisions

### 1. The blend is OpenSearch's `hybrid` query, not a `knn` clause with boosts

PDD §11 asks for "hybrid BM25 + kNN scoring with admin-tunable blend". The obvious implementation — a
`knn` clause in the existing `bool.should` beside the text clauses, with the administrator's weights as
`boost` values — runs, and **it is wrong in a way nothing reports**. BM25 scores are unbounded; a
`knn_vector` score is bounded in a small interval. A "blend" of two numbers on different scales is not a
blend: the keyword half wins every time and the weights mostly do nothing.

OpenSearch's `hybrid` query with a `normalization-processor` exists for precisely this, and its weights
array **is** the admin-tunable blend. The cluster has `opensearch-neural-search` 3.8.0.0 bundled, verified
rather than assumed.

Four facts were established against the running 3.8 cluster rather than from memory, and three of them
shaped the implementation:

| probed                          | found                                                                                      |
| ------------------------------- | ------------------------------------------------------------------------------------------ |
| `hybrid` with **no** pipeline   | the sub-queries **concatenated**, sentinel scores in the billions, the same document twice |
| `hybrid` with **one** sub-query | `min_max` scores every hit `1.0` — the min and max of one list are the same number         |
| `hybrid` + `search_after`       | refused: "\_score sort criteria cannot be applied with any other criteria"                 |
| weights that do not sum to 1.0  | 400 on **every search**                                                                    |

So: the pipeline travels **inline with every query** rather than being a stored pipeline somebody could
delete; `hybridUsesVector` keeps a zero-weighted blend out of the hybrid shape entirely; the weights sum is
a schema refinement in `@jeiger/contracts`, because a console that could save `{0.7, 0.5}` would be a
console that breaks search rather than a save that fails.

### 2. The hybrid cursor is an offset, and the mode is part of the fingerprint

`search_after` is not available, so paging is `from`/`size` bounded by a declared `pagination_depth`. That
is a real limit rather than a bug — a semantic scroll ends where a keyword scroll does not — and it is why
`search.hybrid.paginationDepth` is a setting.

Two rules fall out, and the second is the one worth reading twice:

- a cursor carries **which shape** it belongs to (`a` for `search_after`, `o` for an offset);
- **`fingerprintOf` carries the mode**. A keyword ordering and a hybrid ordering of one query are two
  different orderings, so a cursor from one is not a position in the other. Without this, an administrator
  flipping `search.hybrid.enabled` mid-scroll would resume a stranger's ordering at this reader's position,
  which reads as results randomly going missing.

A hybrid cursor whose embedding cannot be reproduced — the cache expired, the vendor is down, the blend was
turned off — **ends the scroll**. Resuming as a keyword search would be a lie about what the reader is
looking at, and re-serving page one would read as an infinite scroll that jumped to the top.

### 3. `search.vector` is a mapping and everything else is a query

The same asymmetry `search.synonyms` and `search.typo_tolerance` already have, restated because P83b is
where it starts to bite: `search.vector` decides whether the index carries a `knn_vector` field and how
wide, so changing it needs the index **rebuilt**; `search.hybrid`, `search.nl`, `search.voice` and
`search.suggestions` are read per search and are live on the next one. An operator who wants semantic
ranking off _now_ flips `search.hybrid.enabled` and nothing is rebuilt.

`space_type` is stated as `cosinesimil` rather than defaulted. The default is `l2`, which on unnormalised
embeddings ranks partly by vector _magnitude_ — a longer listing looking more or less relevant for reasons
that have nothing to do with what either listing says. The wrong space produces plausible neighbours rather
than an error.

### 4. The rebuild buys the alias swap back with dual writing

`ReindexService` upserts into the live index and sweeps what it did not write, and its header states
exactly why it does not swap: "documents written by change-data capture _during_ the build go to the old
index, and the alias swap throws them away."

`RebuildService` is the second operation, for the case the first cannot cover. The new index is created
carrying a second alias, `<alias>-building`; `SearchIndexService.writeTargetsOf` resolves it before every
write, so while a rebuild is running every CDC write and delete lands in **both** indices. The live alias
never includes the new index, so no reader sees a half-built one and nothing is returned twice. One atomic
`_aliases` call then moves the live alias and drops the building marker together.

Four cases, and all four land correctly:

| when the row changed               | what happens                                       |
| ---------------------------------- | -------------------------------------------------- |
| before the walk reaches it         | the walk reads PostgreSQL and writes the new value |
| after the walk has passed it       | the CDC write dual-writes into the new index       |
| deleted before the walk reaches it | `load` answers `null`; it is never written         |
| deleted after the walk passed it   | the CDC delete dual-writes and removes it          |

**The one race is closed by arithmetic.** The dual-write target is cached for `BUILD_TARGET_CACHE_MS` so
CDC does not ask the cluster before every write; a handler holding an entry populated _before_ the building
alias existed would write to the live index alone. So the rebuild waits `REBUILD_DUAL_WRITE_SETTLE_MS` —
twice the cache lifetime — after claiming its target and before walking, which makes every entry read from
then on one that was populated after the claim. Four seconds on an operation that takes minutes.

The marker lives in **OpenSearch's own alias metadata** rather than in Redis or a table: there is nothing
to keep in step with the indices themselves, and an abandoned rebuild is visible to anybody listing
aliases.

A rebuild is **not idempotent** — a retry would build a second index and abandon the first — so the job is
`UnrecoverableError` on any failure. That is the safe outcome and the one worth guaranteeing: a failed
rebuild has left the alias exactly where it was, so search is complete and unchanged.

### 5. `AiGateKey` — a `null` feature key is the honest answer, not a hole

`run()` reads its gate off `ai_prompts.feature_key` and always has one. `embed` and `transcribe` do not, so
the caller names it — and `null` is a real answer.

P83a's rule, now in the engine: feature map §29's matrix sells no tier of semantic, natural-language or
voice search, so naming a key for them would refuse **every** account at `can()`'s `plan` step, including
the paying ones, because no plan grants a key no plan sells. And the indexer embeds with no account at all,
so there are no plans to resolve against in the first place.

`null` skips `can()` and nothing else: the kill switch still refuses, an unconfigured provider still
refuses, and a _mistyped_ key is still `not_entitled` rather than a silent ungating. What stands in for the
capability on a call a person triggers is on the route and checkable by a reviewer — the session
requirement and the throttle bucket.

### 6. Every model call on the search path is cached, bounded, and degrades to what the platform did before

Three of them: the query embedding, the natural-language parse, and (on its own route) the transcription.
The first two share one rule, because a search that 500s because a vendor was slow is a far worse outcome
than a search ranked by BM25:

- **cached**, keyed by `normaliseSearchText` — the same spelling of "the same query" the analytics
  aggregate and the editorial slots already use — so one popular phrase costs one vendor call rather than
  one per searcher. The key is a hash, because a Redis key listing should not be a list of what people
  searched for.
- **bounded** below every configurable AI timeout, because `ai.timeout_ms` is sixty seconds and an API
  replica holding a search open for a minute is a replica serving nothing.
- **degrading to the keyword search**, which is exactly what this platform did before P83b, so there is no
  user-visible failure mode at all.

The query embedding's TTL is **load-bearing rather than a knob**: a cache lifetime shorter than a reading
session would turn decision 2's cursor rule into a visible bug, which is why it is a constant with an
argument.

Voice search is the exception: a recording with no transcript has **nothing to search**, so it is refused
rather than degraded, with `off`, `unavailable`, `too_large` and `unsupported_audio` kept apart because
they are four different things to do about it.

One asymmetry worth naming: `AiEnginePort.transcribe` takes a caller timeout and `embed` does not, so
the embedding's only bound is `QueryEmbeddingService`'s own race. Nothing below that line would stop an
API replica holding a search open for `ai.timeout_ms` — sixty seconds, a number chosen for a batch job.

### 7. The natural-language parse is a shortcut to the filter panel, not a second query language

`QA-1`'s citation rule applied to filters. Everything the model may emit is a filter `SearchQuerySchema`
already has, the model names **slugs and names** rather than ids it would have to invent, and every one is
resolved against what this deployment actually carries — what does not resolve is dropped. An invented
filter renders exactly like a chosen one and silently changes what the reader is shown.

Three consequences:

- the interpretation is **returned to the client** (`interpreted`), so a reader can see what was assumed
  and take it back off. It is an _extension_ of `SearchResponseSchema` rather than a field on it, because
  `search-semantic.ts` imports `search.ts` and the reverse would be a cycle — and because an ordinary
  search's response is then byte-for-byte what it was before;
- **explicit always wins.** A reader who removed the "open now" chip must not have it inferred back;
- the catalogue is built from **what the model named**, not from the phrase, because `locations` is a
  GeoNames import of millions of rows. An **ambiguous place name is dropped**: London is in England and in
  Ontario, and picking one would be the silent wrongness the whole parse exists to avoid (q568).

`search.nl` ships **enabled with a prompt key `ai_prompts` does not carry**, so the engine refuses at
`unknown_prompt` and a fresh deployment behaves exactly as it did before. Writing the prompt is the only
step.

### 8. Suggestions and trending answer q127, and pass two rules that are not the same rule

A `query` suggestion is a phrase one person typed being shown to another, and `search_query_stats` is safe
to _count_ and not safe to _publish_. So it passes **both**:

- **`search.suggestions.minSearches`** — a volume floor in the spirit of `rsvp.insights_min_cohort`,
  applied as a `HAVING` so a phrase below it never leaves the database. It counts **searches, not
  searchers**, and it cannot count searchers: doing so would mean attributing a query to a person,
  which is the thing this table is designed not to do. One determined person clears any floor;
- **`isPublishableQueryText`** — the platform's own scrubber. No count fixes a phone number two hundred
  people searched for, and a search box is exactly where people paste an address, an email and their own
  name.

The other two kinds are already public: a category is a catalogue and an entity is a document a
logged-out visitor can search for by hand. Entity suggestions use `match_phrase_prefix` on the existing
`name` field rather than a `search_as_you_type` field, because the second would be a mapping change and
therefore a rebuild, for a panel — and they filter on `searchable` like every other read of these
indexes, because a type-ahead offering a private group would be a leak with a click behind it.

A recent search staying in the browser's own storage is still right: this is the **population** half.

### 9. Voice search needs a session, and the reason is money rather than privacy

It is the one route on `SearchController` that is not `@Public()`. A text search is free and cacheable; a
transcription is a per-call vendor charge on a recording **nothing can cache**, because every recording is
unique — so an anonymous route would be a money faucet with no account to rate-limit. `AiThrottle` is the
second half: the `otp` bucket's argument applied to a different vendor.

`SRCH-1`'s promise that the directory is searchable logged-out is untouched — typing still works.

**The audio is never stored.** It is a request body on its way to a vendor and back as a string — not a
`media` upload, because everything in `modules/content` is kept by design and a recording of somebody's
voice is the last thing that should be. The **magic bytes** decide what it is, against
`upload.allowed_audio_mime_types` (the platform's one statement of what its own recorders emit; a second
list here would drift the first time a phone OS changed container), and a refusal never carries the
vendor's message, which for a transcription can be a fragment of what somebody said.

### 10. The embedder sits in `modules/search`, and three rules make it cost money rather than time

A module that owns indexable rows builds the _words_; it must not learn that a model exists, which vendor
answers, how wide a vector is, or that any of it is switchable. So the embedding is attached to a document
the source has already finished, and five modules stay unaware P83b happened.

- **A document whose words have not changed is not re-embedded.** The fingerprint rides beside the vector
  (`embeddingHash`), the batch reads back what is indexed in one `mget`, and only the misses reach the
  vendor — so a rebuild of an unchanged corpus buys nothing. It covers the **model and the dimension** as
  well as the text, because vectors from two models are not comparable and an index holding both gives
  plausible, wrong neighbours rather than an error anybody would see.
- **An embedding failure never fails an index write.** The document is written _without_ a vector. Search
  degrading from hybrid to keyword while a vendor is down is an inconvenience; an indexer that stops
  writing documents is a directory that silently stops updating.
- **A refusal that cannot change within a run stops the run asking** (`disabled`, `no_provider`,
  `not_entitled`, `prompt_limit`). `provider_error` is deliberately not in that set: a 500 from a vendor is
  exactly the failure that clears on its own, and treating it as permanent would leave a whole rebuild
  unembedded over one bad minute.

## Consequences

- Turning `search.vector` on is now **two operations**: write the setting, then `POST
/admin/search/rebuild`. The admin controller's header states which change needs which, because running a
  _reindex_ after turning the vector on would not merely fail to add vectors — it would stop indexing every
  document the embedder touched.
- `SearchResponseSchema` is **unchanged**; `InterpretedSearchResponseSchema` extends it, and the Nest
  DTO gained an optional `interpreted` that is absent unless `?nl=true` (see decision 7).
- A new throttle bucket, `ai` — a new entry inside the existing `throttle.buckets` catalogue row
  rather than a new row.
- `search_query_stats` gained two reads and no writes; it still carries no account id in any form (q67).
- Nothing changes on a deployment with no AI provider configured: `search.hybrid` ships off, every model
  call refuses at `no_provider` or `unknown_prompt`, and the suggestion panel answers from the aggregate
  alone.
- `POST /search/voice` joins the sixty-odd routes waived `universal` — authenticated, gated by nothing
  a plan sells — and is the first whose bound is a bucket sized for a _vendor bill_ rather than for
  abuse. The waiver names why; `test/modules/search/controllers.test.ts` asserts the bucket, because
  `universal` itself cannot.

## Alternatives considered

**A `knn` clause with boosts in the existing `bool` query.** Keeps `search_after` and the unbounded scroll,
and costs the feature: unnormalised scores mean the weights do not blend. Rejected — an admin-tunable blend
that does not tune is the requirement not implemented.

**Reciprocal-rank fusion in the service.** Scale-free, property-testable, and it would have put the
arithmetic in `@jeiger/contracts` where this codebase likes it. Rejected because it cannot page at all
without materialising a bounded candidate pool and paginating over it in memory — more machinery than the
offset cursor, for an ordering the cluster is willing to compute.

**A naive alias swap, accepting the lost CDC writes.** Rejected: `reindex.service.ts` already documents
that loss as the reason it does not swap, and a rebuild that silently drops the changes made during it is
worse than one that takes four more seconds.

**A Redis marker for the dual-write target.** Works, and adds a store to keep in step with the indices. The
building alias is the same information in the place the indices already are.

**Automatic natural-language parsing on every search with text.** Rejected: a model call on the hottest
read path, per search, for a client that may not render the chips. `?nl=true` is the client saying it will.
