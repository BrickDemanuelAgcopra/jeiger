/**
 * The names, numbers and field weights this module writes into OpenSearch,
 * `admin_audit` and the `indexer` queue.
 *
 * In one file for the reason `business.constants.ts` and `geo.constants.ts`
 * give: a literal at the call site is a string that gets misspelt once and
 * silently splits an audit trail — or, here, writes to an index nothing reads.
 */

/**
 * The suffix of the first concrete index behind each alias.
 *
 * `indexName(prefix, 'business')` is an **alias**, and it points at
 * `<alias>-000001`. Creating an index under the alias's own name would work
 * today and make a zero-downtime mapping change impossible later: you cannot
 * point an alias at a new index when something else already owns the name.
 * The index template claims `<alias>*`, so the dated or numbered index inherits
 * the mapping — which is what `indexPattern`'s trailing `*` was written for.
 */
export const FIRST_CONCRETE_INDEX_SUFFIX = '-000001';

/** Documents per `_bulk` request during a reindex. */
export const REINDEX_BULK_SIZE = 500;

/** Ids read from a source per `scan` call. Two bulk batches, so the pipe stays full. */
export const REINDEX_SCAN_SIZE = 1_000;

/**
 * How long a scan-and-sweep reindex may run before its cursor is abandoned.
 *
 * A ceiling on work rather than a product rule, so it is a constant — the
 * argument `DUPLICATE_CANDIDATE_LIMIT` makes. It exists because the stale sweep
 * at the end of a run deletes everything not stamped with the run id, and a run
 * that has been going for hours is a run whose early documents may since have
 * been legitimately deleted and re-created.
 */
export const REINDEX_MAX_RUN_MS = 60 * 60 * 1_000;

/**
 * How much of the "open now" horizon must remain before a document is re-expanded.
 *
 * `search.open_now_horizon_days` is how far ahead opening hours are written
 * into a document; this is the margin the refresh job works to. Two days,
 * because the job runs daily and a single missed run must not leave a listing
 * reporting itself closed forever.
 */
export const OPEN_WINDOW_REFRESH_MARGIN_DAYS = 2;

/** Documents re-expanded per refresh run. Bounded so one run cannot monopolise the worker. */
export const OPEN_WINDOW_REFRESH_BATCH = 1_000;

/**
 * Field weights for free-text relevance.
 *
 * **These are not `SRCH-4`'s ranking weights.** That requirement asks for
 * admin-tunable *signals* — location, interest, date, popularity, engagement,
 * quality, sponsorship — which are properties of the searcher and the result,
 * and P83 owns them along with the console that tunes them. These are field
 * weights inside one text query: a statement that a match on a listing's name
 * means more than a match in the middle of its description, which is a property
 * of text search itself and is no more configurable than BM25's own constants.
 *
 * Kept here rather than inline so the query builder and its tests read the same
 * numbers.
 */
export const TEXT_SEARCH_FIELDS = [
  'name^4',
  'tags.text^2',
  'categoryLabels^2',
  'keywords^2',
  'description',
] as const;

/** Fields a highlighted fragment may come from — `BIZ-6`'s snippet. */
export const HIGHLIGHT_FIELDS = ['name', 'description', 'keywords'] as const;

/** Fragments returned per hit, matching `SearchResultCardSchema.snippet`'s cap. */
export const HIGHLIGHT_FRAGMENT_COUNT = 3;
export const HIGHLIGHT_FRAGMENT_SIZE = 160;

/** Analyzer and filter names, referenced by both the mapping and its tests. */
export const ANALYZER_NAMES = {
  /** Indexing: folded and lower-cased, no synonyms — see `index-settings.ts`. */
  text: 'jeiger_text',
  /** Querying: the same, plus the administrator's synonym graph when there is one. */
  textSearch: 'jeiger_text_search',
  synonymFilter: 'jeiger_synonyms',
} as const;

/*
 * -------------------------------------------------------------------------
 * `SRCH-2` — embeddings, the rebuild, and the caches on the query path (P83b)
 * -------------------------------------------------------------------------
 */

/**
 * Texts per embedding request.
 *
 * Smaller than `REINDEX_BULK_SIZE`, because the two bound different things: a
 * bulk write is one round trip to a cluster on the same network, and an
 * embedding request is a paid call to a vendor with its own input ceiling. A
 * hundred is comfortably under every provider's documented per-request limit
 * and large enough that a five-hundred-document page costs five calls.
 */
export const EMBED_BATCH_SIZE = 100;

/**
 * The `AiRefusedError` reasons that will answer the same way for the rest of a
 * run, so the run stops asking.
 *
 * Each of these is deployment or budget state — AI is off, no vendor is
 * configured for embeddings, the account is not entitled, the daily limit is
 * spent — and none of them clears between one document and the next.
 * `provider_error` is deliberately **not** here: a 500 or a timeout from a
 * vendor is precisely the failure that clears on its own, and treating it as
 * permanent would leave a whole rebuild unembedded over one bad minute.
 *
 * Two of the four cannot be produced by the call the indexer actually makes:
 * `AiService.embed` with a `null` gate key returns before `can()` and applies no
 * per-prompt daily cap, so `not_entitled` and `prompt_limit` are unreachable
 * today. They are listed anyway because the classification is about the
 * *reason*, not about which caller can reach it — a later caller that passes a
 * real feature key gets the right behaviour without anybody remembering to add
 * them.
 */
export const PERMANENT_EMBED_REFUSALS = [
  'disabled',
  'no_provider',
  'not_entitled',
  'prompt_limit',
] as const;

/**
 * The alias a rebuild's target index carries while it is being built.
 *
 * `<alias>-building`. It is the dual-write marker and it lives in OpenSearch's
 * own metadata rather than in Redis or a table, so there is nothing to keep in
 * step with the indices themselves and an abandoned rebuild is visible to
 * anybody who lists the aliases. `SearchIndexService` resolves it before every
 * write; `<alias>` — what every reader uses — never includes it, so a search
 * cannot see a half-built index or return one document twice.
 */
export const BUILDING_ALIAS_SUFFIX = '-building';

/**
 * How long the resolved dual-write target is cached, in milliseconds.
 *
 * Every change-data-capture write would otherwise ask OpenSearch "is a rebuild
 * running?" before writing, doubling the calls on the indexer's hot path. Two
 * seconds is short enough to be irrelevant to an operator and long enough to
 * make the question free.
 *
 * It also has to be *bounded* rather than merely short, because
 * `REBUILD_DUAL_WRITE_SETTLE_MS` below is derived from it.
 */
export const BUILD_TARGET_CACHE_MS = 2_000;

/**
 * How long a rebuild waits after claiming its target before it starts walking.
 *
 * Twice the cache lifetime, and this is the whole of why a rebuild loses
 * nothing. A CDC handler holding a cache entry populated *before* the building
 * alias existed would write to the live index only, and if that write landed
 * after the walk had already passed the row, the new index would keep the stale
 * document. Waiting `2 × TTL` makes that impossible: every entry read from here
 * on was populated at most one TTL ago, which is after the alias was created.
 *
 * Four seconds, on an operation that takes minutes.
 */
export const REBUILD_DUAL_WRITE_SETTLE_MS = 2 * BUILD_TARGET_CACHE_MS;

/**
 * How long a query's embedding is kept in Redis.
 *
 * A day, and the number is load-bearing rather than a guess: the hybrid cursor
 * names the mode it was minted in, and a page that cannot reproduce its
 * embedding ends the scroll rather than silently resuming a different ordering.
 * A TTL shorter than a reading session would turn that safety rule into a
 * visible bug. A day also means a popular query is embedded once rather than
 * once per searcher, which is the difference between semantic search costing
 * pennies and costing per search.
 */
export const QUERY_EMBEDDING_TTL_SECONDS = 24 * 60 * 60;

/**
 * How long a natural-language interpretation is kept.
 *
 * Shorter than the embedding's, because an interpretation resolves category and
 * location **ids** — so a renamed or retired category would keep being inferred
 * from a cached parse. An hour bounds that without giving up the saving on the
 * phrases people actually repeat.
 */
export const NL_INTERPRETATION_TTL_SECONDS = 60 * 60;

/**
 * How many documents a type-ahead may read from the index.
 *
 * Equal to `search.suggestions.maxResults`' own schema maximum today, so it
 * clamps nothing — which is the point: it is the bound that stays true if that
 * maximum is ever raised, so widening a product decision cannot silently widen
 * a per-keystroke query. The distinction the media constants draw, with the
 * config row as the product decision and this as the resource bound.
 */
export const SUGGEST_ENTITY_LIMIT = 25;

/**
 * How many terms one `match_phrase_prefix` may expand its last token into.
 *
 * OpenSearch's own default is 50 and its documentation warns that the clause
 * gets expensive as this grows — on a type-ahead, which fires per keystroke,
 * the cheaper end is the right one. Twenty is far more names than a panel of
 * eight can show.
 */
export const SUGGEST_NAME_MAX_EXPANSIONS = 20;

/**
 * How many category ids and how many topic ids one viewer's affinity may carry
 * into a `terms` clause (`SRCH-4`).
 *
 * A resource bound rather than a product rule — `SUGGEST_ENTITY_LIMIT`'s
 * distinction — and the number that matters is the *query* it produces: a
 * `terms` clause naming forty ids is ordinary, and somebody who has joined four
 * hundred groups would otherwise build one naming four hundred, on the hottest
 * read path in the system. Sixty is far more than a personalised ordering can
 * use: past a few dozen interests, "this result matches something you like" has
 * stopped distinguishing anything.
 */
export const VIEWER_AFFINITY_MAX_TERMS = 60;

/**
 * How long a viewer's resolved affinity is kept.
 *
 * Minutes rather than `QUERY_EMBEDDING_TTL_SECONDS`' day, because this one is
 * *about a person* and a person can act on it: joining a group and expecting
 * the next search to notice is a reasonable thing to expect, and a day of cache
 * would make it look broken. Ten minutes is far longer than a reading session,
 * so a cursor minted at the top of a scroll still reproduces its signature at
 * the bottom — which is the property that keeps `search_after` honest.
 */
export const VIEWER_AFFINITY_TTL_SECONDS = 600;

/**
 * How long a search will wait for the affinity registry before ranking without
 * it.
 *
 * `EMBED_RACE_MS`' argument applied to a database read rather than a vendor
 * call: the registry's contributors are two indexed queries in other modules,
 * a hundred milliseconds is several times a healthy pair, and nothing else
 * below this line would stop a slow module holding an API replica open. A
 * search that loses this race ranks on the other five terms.
 */
export const VIEWER_AFFINITY_RACE_MS = 100;

/** Redis key prefixes. Namespaced so an operator scanning knows whose they are. */
export const SEARCH_CACHE_PREFIXES = {
  queryEmbedding: 'search:qvec:',
  interpretation: 'search:nl:',
  viewerAffinity: 'search:affinity:',
} as const;

/** Jobs on the `indexer` queue. */
export const INDEXER_JOBS = {
  reindex: 'search.reindex',
  refreshOpenWindows: 'search.refresh-open-windows',
  rebuild: 'search.rebuild',
  /**
   * P83e · `SRCH-4`. No longer scheduled here: the build moved to the
   * `search-discovery` queue in `api-worker` (TASK-108z). The name stays so a
   * job the old schedule left behind is recognised and dropped, not
   * dead-lettered as unknown.
   */
  relatedQueries: 'search.related-queries',
} as const;

/** The `search-discovery` queue, drained by `api-worker` (TASK-108z). */
export const SEARCH_DISCOVERY_QUEUE = 'search-discovery' as const;

/** Jobs on the `search-discovery` queue. */
export const SEARCH_DISCOVERY_JOBS = {
  /** P83e · `SRCH-4` — the nightly "People also search for" build. */
  relatedQueries: 'search.related-queries',
} as const;

/** The repeatable schedule for the open-window refresh: daily, off the hour. */
export const OPEN_WINDOW_REFRESH_CRON = '17 3 * * *';

/**
 * The repeatable schedule for the related-query build: daily, before the
 * open-window refresh and well after midnight UTC.
 *
 * Off the hour for `OPEN_WINDOW_REFRESH_CRON`'s reason, and at a *different*
 * minute from it: the two now run in different processes (TASK-108z), but
 * against the same cluster, and a shared minute would have a run of two hundred
 * searches competing with the hours re-expansion every night for no reason.
 */
export const RELATED_QUERIES_CRON = '43 2 * * *';

/**
 * The most topic buckets one "suggested interests" aggregation will ask for.
 *
 * A **query bound**, not a product rule, which is why it is a constant here and
 * not a config row — the `VIEWER_AFFINITY_MAX_TERMS` argument: the answer is
 * already bounded by `search.max_result_count`, and this exists so that an
 * administrator raising *that* ceiling cannot accidentally ask the cluster for
 * a bucket per topic in the catalogue.
 */
export const SUGGESTED_INTEREST_CANDIDATES = 200;

export const SEARCH_AUDIT_ACTIONS = {
  settingWrite: 'search.setting.write',
  slotCreate: 'search.featured_slot.create',
  slotUpdate: 'search.featured_slot.update',
  slotDelete: 'search.featured_slot.delete',
  reindex: 'search.reindex',
  /** Distinct from `reindex`: this one replaces the index behind the alias. */
  rebuild: 'search.rebuild',
} as const;

export const SEARCH_ENTITY_TYPES_AUDIT = {
  setting: 'search_setting',
  slot: 'search_featured_slot',
  index: 'search_index',
} as const;

/**
 * The `entity_type` written to `search_query_stats` for a search that covered
 * every enabled index.
 *
 * A sentinel rather than `NULL`, because the column is part of the primary key
 * and PostgreSQL primary keys are `NOT NULL`. It maps to `null` on the wire —
 * `SearchQueryStat.entityType` — so a client never has to know the column has
 * a spelling for "all of them".
 */
export const ALL_ENTITY_TYPES = 'all';
