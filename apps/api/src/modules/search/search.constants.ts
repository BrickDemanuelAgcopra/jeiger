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

/** Jobs on the `indexer` queue. */
export const INDEXER_JOBS = {
  reindex: 'search.reindex',
  refreshOpenWindows: 'search.refresh-open-windows',
} as const;

/** The repeatable schedule for the open-window refresh: daily, off the hour. */
export const OPEN_WINDOW_REFRESH_CRON = '17 3 * * *';

export const SEARCH_AUDIT_ACTIONS = {
  settingWrite: 'search.setting.write',
  slotCreate: 'search.featured_slot.create',
  slotUpdate: 'search.featured_slot.update',
  slotDelete: 'search.featured_slot.delete',
  reindex: 'search.reindex',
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
