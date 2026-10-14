/**
 * `SRCH-2` — semantic, natural-language and voice search, suggestions and
 * trending (PDD §11 "hybrid BM25 + kNN scoring with admin-tunable blend";
 * feature map §5 rows 2 and 3; ADR-092).
 *
 * Separate from `search.ts` rather than appended to it, for the reason
 * `rps-projection.ts` is separate from `rps.ts`: that file is the *query a
 * caller sends and the card it gets back*, and every client parses it on every
 * search. This is the half of search that only exists when an administrator has
 * turned a model on, and a reader looking for "what does a filter mean" should
 * not have to scroll past it.
 *
 * ## Four rules live here, and each one is applied twice
 *
 *  - **`hybridWeights`** — the blend. OpenSearch's `normalization-processor`
 *    takes an *array* whose order is the order of the sub-queries and **whose
 *    entries must sum to exactly 1.0**, which it enforces with a 400 on every
 *    search. A console that could save `{ keyword: 0.7, semantic: 0.5 }` would
 *    be a console that breaks search until somebody notices, so the sum is a
 *    schema refinement here and the array is built by one function.
 *  - **`embeddingTextOf`** — what is actually embedded. The indexer builds it
 *    and `embeddingFingerprintOf` decides whether a document needs re-embedding;
 *    two spellings would re-embed every document on every run, which is a
 *    vendor bill rather than a bug you notice.
 *  - **`readSearchInterpretation`** — the natural-language parse. A model names
 *    a category, a place, a price band; **anything the platform does not have is
 *    dropped, and a parse that survives with nothing left is not an
 *    interpretation.** The `QA-1` rule ("an answer whose citations name nothing
 *    supplied is refused") applied to filters: an invented filter reads exactly
 *    like a real one, and it silently changes what the reader is shown.
 *  - **`isPublishableQueryText`** — whether a phrase somebody typed may be shown
 *    back to *other* people as a suggestion or a trending term. A search box is
 *    a place people paste an address, a phone number and their own name.
 *
 * ## What is deliberately not here
 *
 * **No OpenSearch bodies.** `hybridNormalizationWeights` produces the array and
 * nothing else; the `hybrid` query, the search pipeline and the `knn` clause are
 * `apps/api`'s, because an index query is not a wire contract and a client that
 * could build one would be a client that could ask the cluster anything.
 *
 * **No hash.** `embeddingFingerprintOf` takes the digest function, because
 * `node:crypto` may not be imported from this barrel — the P62 rule: Next pulls
 * every barrel export into a browser chunk and polyfills `node:crypto` with
 * something that `eval`s. `@jeiger/contracts/crypto` is the subpath for a
 * Node-only helper, and this needs no browser twin.
 */

import { z } from 'zod';

import { PriceLevelSchema } from './business.js';
import { scrubPii } from './pii.js';
import { IdSchema } from './primitives.js';
import {
  EventFormatSchema,
  SearchEntityTypeSchema,
  SearchResponseSchema,
  TimeOfDayBandSchema,
  normaliseSearchText,
} from './search.js';

/*
 * ---------------------------------------------------------------------------
 * The blend — PDD §11, "hybrid BM25 + kNN scoring with admin-tunable blend"
 * ---------------------------------------------------------------------------
 */

/**
 * How the two sub-queries' scores are put on one scale before they are combined.
 *
 * The names are OpenSearch's `normalization-processor` techniques, verified
 * against the 3.8 cluster rather than remembered. It matters more than it looks:
 * BM25 is unbounded and a `knn_vector` score is bounded in a small interval, so
 * **without normalization a weight is not a blend** — it is a boost on two
 * numbers that are not comparable, and the keyword half wins every time.
 */
export const HYBRID_NORMALIZATIONS = ['min_max', 'l2', 'z_score'] as const;
export const HybridNormalizationSchema = z.enum(HYBRID_NORMALIZATIONS);
export type HybridNormalization = z.infer<typeof HybridNormalizationSchema>;

/** How the two normalized scores become one. Also OpenSearch's own list. */
export const HYBRID_COMBINATIONS = ['arithmetic_mean', 'geometric_mean', 'harmonic_mean'] as const;
export const HybridCombinationSchema = z.enum(HYBRID_COMBINATIONS);
export type HybridCombination = z.infer<typeof HybridCombinationSchema>;

/**
 * How far the weights may be from summing to one before the schema refuses.
 *
 * OpenSearch compares the sum against 1.0 with a tolerance of its own, and the
 * pair that matters here is one it would *accept* and an exact `=== 1` would
 * refuse: a save that succeeds and a search that 400s is the worst of both
 * outcomes, so this side is the looser of the two. It is still far tighter than
 * anything a slider produces — a tenth of a percent is refused.
 *
 * (Two complementary doubles do in fact sum to exactly one, so this is slack
 * for a caller that computed its weights some other way rather than for the
 * arithmetic of the obvious pairs.)
 */
export const HYBRID_WEIGHT_TOLERANCE = 1e-6;

/**
 * `search.hybrid` — the whole of the query-side semantic switch.
 *
 * Separate from `search.vector`, and the split is the same asymmetry synonyms
 * and typo tolerance already have: **`search.vector` is a mapping** (is there a
 * `knn_vector` field, and how wide), so changing it needs the index rebuilt;
 * **this is a query**, so changing it is live on the next search. An operator
 * who wants semantic search off *now* flips this one and nothing is rebuilt.
 *
 * It ships off, and `weights` ships at the keyword end rather than at a middle
 * nobody chose: turning the feature on should not silently re-rank a directory
 * that has been tuned around BM25. PRD §12.
 */
export const SearchHybridSchema = z
  .object({
    /** Whether a search with text runs the hybrid query at all. */
    enabled: z.boolean(),
    normalization: HybridNormalizationSchema,
    combination: HybridCombinationSchema,
    /** The blend. Both are required and together they must make one. */
    weights: z
      .object({
        /** BM25 — the text clauses `TEXT_SEARCH_FIELDS` scores. */
        keyword: z.number().min(0).max(1),
        /** kNN over the document embedding. */
        semantic: z.number().min(0).max(1),
      })
      .strict(),
    /**
     * `k` for the kNN clause: how many nearest documents the vector half
     * contributes at all. Beyond it a result can still be found by the keyword
     * half, which is why a reader scrolling past `k` sees BM25 results rather
     * than an empty page.
     */
    knnK: z.int().min(1).max(10_000),
    /**
     * How deep the hybrid query may be paged (`pagination_depth`).
     *
     * The hybrid query cannot be paged with `search_after` — it refuses a sort
     * with an id tiebreaker, and `_score` alone is not a total order — so its
     * cursor is an offset, and an offset re-scores the whole prefix on every
     * page. This is the bound on that cost, and it is why a semantic scroll
     * ends where a keyword scroll does not.
     */
    paginationDepth: z.int().min(10).max(10_000),
    /**
     * Shorter queries are not embedded.
     *
     * A one- or two-character query has no semantics to find; embedding it
     * costs a vendor call to rank by noise, and it is the query a client sends
     * on every keystroke.
     */
    minQueryLength: z.int().min(1).max(50),
  })
  .strict()
  .refine(
    (hybrid) =>
      Math.abs(hybrid.weights.keyword + hybrid.weights.semantic - 1) <= HYBRID_WEIGHT_TOLERANCE,
    {
      message: 'The keyword and semantic weights must add up to 1',
      path: ['weights'],
    },
  )
  .refine((hybrid) => hybrid.paginationDepth >= hybrid.knnK, {
    message: 'pagination cannot go deeper than the vector half reaches',
    path: ['paginationDepth'],
  });
export type SearchHybrid = z.infer<typeof SearchHybridSchema>;

/**
 * The weights, in the order the sub-queries are sent.
 *
 * One function rather than an inline array literal at the call site, because
 * the processor matches weights to sub-queries **positionally** and nothing in
 * the request says which is which. Swapping them is a silent inversion of the
 * administrator's setting: searches still work, they are just ranked by the
 * opposite of what the console shows. `buildHybridBody` sends keyword first.
 */
export function hybridNormalizationWeights(hybrid: SearchHybrid): [number, number] {
  return [hybrid.weights.keyword, hybrid.weights.semantic];
}

/**
 * Whether the blend leaves the vector half anything to say.
 *
 * A weight of zero is a legitimate way for an administrator to hold the feature
 * on and watch it do nothing, and running the second sub-query for it would be
 * an embedding call per search bought for a multiplication by zero.
 *
 * It is also the guard against a subtler failure found on the cluster: a
 * `hybrid` query with **one** sub-query and `min_max` normalization scores
 * every hit `1.0` — the minimum and the maximum of one list are the same
 * number — so the ordering collapses entirely. A hybrid query is never the
 * right shape for one clause.
 */
export function hybridUsesVector(hybrid: SearchHybrid): boolean {
  return hybrid.enabled && hybrid.weights.semantic > 0;
}

/*
 * ---------------------------------------------------------------------------
 * What gets embedded
 * ---------------------------------------------------------------------------
 */

/**
 * The fields of a document whose words carry its meaning.
 *
 * Not every field: an id, a price and a set of category *ids* are facts a
 * filter answers exactly, and putting them in the embedded text would push the
 * vector around without making any query closer to any document. What is here
 * is what somebody would say if you asked them to describe the thing.
 */
export interface EmbeddableDocument {
  readonly name?: string | null | undefined;
  readonly description?: string | null | undefined;
  readonly keywords?: readonly string[] | null | undefined;
  readonly categoryLabels?: readonly string[] | null | undefined;
  readonly tags?: readonly string[] | null | undefined;
  readonly city?: string | null | undefined;
}

/**
 * How many characters of a document are embedded.
 *
 * A ceiling rather than a product rule, so it is a constant — the argument the
 * media module's `MAGIC_BYTE_SAMPLE_SIZE` makes. Every embedding model has an
 * input limit and every one of them charges by the token; a listing with a
 * 40 000-character description would otherwise cost forty times what its
 * neighbour costs to say roughly the same thing. The first two thousand
 * characters of a listing are its name, its categories and the opening of its
 * description, which is where its meaning is.
 */
export const EMBEDDING_TEXT_MAX_CHARS = 2_000;

/**
 * The exact text a document is embedded as.
 *
 * Pure, and deliberately the *only* definition: the indexer embeds this string
 * and `embeddingFingerprintOf` hashes it to decide whether the vector already
 * on the document is still right. A second spelling anywhere would make every
 * fingerprint miss, and a fingerprint that always misses is a re-embed of the
 * whole corpus on every reindex — the one failure here that costs money rather
 * than correctness.
 *
 * Fields are joined with newlines and empty ones are dropped, so a listing with
 * no description does not embed a blank line that a listing with one does not
 * have.
 */
export function embeddingTextOf(document: EmbeddableDocument): string {
  const parts = [
    document.name,
    (document.categoryLabels ?? []).join(', '),
    (document.tags ?? []).join(', '),
    document.city,
    (document.keywords ?? []).join(', '),
    document.description,
  ];

  return parts
    .map((part) => (part ?? '').trim())
    .filter((part) => part.length > 0)
    .join('\n')
    .slice(0, EMBEDDING_TEXT_MAX_CHARS);
}

/**
 * The stamp written beside a vector, so a reindex can skip re-embedding it.
 *
 * It covers the **model and the dimension as well as the text**, because a
 * vector is only comparable with vectors from the same model: an administrator
 * who switches `ai.models`' embedding entry must get a corpus re-embedded, and
 * a fingerprint over the text alone would tell every document it was already
 * fine — leaving an index where half the vectors are in one space and half in
 * another, which produces plausible, wrong neighbours rather than an error.
 *
 * `digest` is a parameter for the reason the header gives: `node:crypto` may
 * not be reached from this package's barrel.
 */
export function embeddingFingerprintOf(
  text: string,
  model: string,
  dimension: number,
  digest: (input: string) => string,
): string {
  return digest(`${model}\u0000${String(dimension)}\u0000${text}`);
}

/*
 * ---------------------------------------------------------------------------
 * Natural-language search — feature map §5 row 3
 * ---------------------------------------------------------------------------
 */

/**
 * What a model is allowed to have understood.
 *
 * Every field maps onto a filter `SearchQuerySchema` already has, and nothing
 * here is a filter the platform cannot apply — the interpretation is a
 * *shortcut to the filter panel*, not a second query language. Which is also
 * why it carries no free-form clause: a model that could emit one would be
 * emitting a query nobody can show the reader or let them undo.
 *
 * `text` is what is left after the filters were taken out, and it becomes `q`.
 * It may be empty: "restaurants open now near me" is entirely filters.
 */
export const SearchInterpretationSchema = z
  .object({
    /** The residual keywords. Empty when the phrase was all filters. */
    text: z.string(),
    categoryIds: z.array(IdSchema).max(10).optional(),
    locationId: IdSchema.optional(),
    types: z.array(SearchEntityTypeSchema).min(1).max(4).optional(),
    openNow: z.literal(true).optional(),
    priceLevels: z.array(PriceLevelSchema).min(1).max(4).optional(),
    minRating: z.number().min(0).max(5).optional(),
    formats: z.array(EventFormatSchema).min(1).max(3).optional(),
    timesOfDay: z.array(TimeOfDayBandSchema).min(1).max(4).optional(),
    /**
     * Which of the above the model inferred, in the order a client should show
     * them back. A chip the reader can remove is the whole reason the
     * interpretation is returned rather than silently applied.
     */
    inferred: z.array(z.string()).max(10),
  })
  .strict();
export type SearchInterpretation = z.infer<typeof SearchInterpretationSchema>;

/**
 * The fields a model's reading of a phrase can fill in, in the order a client
 * shows them back — every one already a filter `SearchQuerySchema` takes, which
 * is what makes an interpretation **pinnable** into an ordinary search the
 * reader owns.
 *
 * Moved from `apps/web`'s `lib/search-params.ts` when the phone became the
 * second surface to apply an interpretation (TASK-094g): which fields exist and
 * which one wins are decisions a second copy could make differently.
 */
export const INTERPRETED_FIELDS = [
  'categoryIds',
  'locationId',
  'types',
  'openNow',
  'priceLevels',
  'minRating',
  'formats',
  'timesOfDay',
] as const;
export type InterpretedField = (typeof INTERPRETED_FIELDS)[number];

/** The filters an interpretation can set, as the query carries them. */
export type InterpretedFilters = Partial<Pick<SearchInterpretation, InterpretedField>>;

/** Which of them this interpretation actually filled in, in catalogue order. */
export function interpretedFields(interpreted: SearchInterpretation): readonly InterpretedField[] {
  return INTERPRETED_FIELDS.filter((field) => interpreted[field] !== undefined);
}

/**
 * The part of an interpretation to apply on top of what the reader chose.
 *
 * **Explicit wins**, mirroring `mergeInterpretation` on the API: a field the
 * reader set themselves (`isExplicit`) is never replaced by what a model thought
 * they meant. `omit` drops one field, which is how an "understood as" chip
 * comes off. The web writes the answer into its address bar (`pinInterpretation`);
 * the phone spreads it over the search it is about to run. The keys come back in
 * {@link INTERPRETED_FIELDS} order.
 */
export function interpretedFiltersToApply(
  interpreted: SearchInterpretation,
  isExplicit: (field: InterpretedField) => boolean,
  omit?: InterpretedField,
): InterpretedFilters {
  const applied: Record<string, unknown> = {};
  for (const field of INTERPRETED_FIELDS) {
    if (field === omit) continue;
    const value = interpreted[field];
    if (value === undefined || isExplicit(field)) continue;
    applied[field] = value;
  }
  return applied as InterpretedFilters;
}

/**
 * `search.nl` — the query-side switch for natural-language parsing.
 *
 * `promptKey` rather than a template: the prompt is an `ai_prompts` row, which
 * is where the model, the guardrails, the daily limit and — crucially — the
 * `feature_key` that gates the call all live. Naming the key in a config row is
 * the `qa.rag_prompt_key` arrangement, and it is what lets an operator move the
 * parse onto a cheaper model without a deploy.
 *
 * It ships **on with a key nothing registers**, which is not a contradiction:
 * `ai_prompts` is empty on every fresh deployment, so the engine refuses at
 * `unknown_prompt` and the search runs the phrase as typed. Shipping the switch
 * off as well would mean an operator who writes the prompt then has to find a
 * second row before anything happens.
 *
 * `timeoutMs` is the caller's own bound, because `ai.timeout_ms` is sixty
 * seconds and this runs inside an HTTP handler — the `qa.rag_timeout_ms`
 * argument, and the reason an API replica does not hold a search open for a
 * minute waiting on a vendor.
 */
export const SearchNaturalLanguageSchema = z
  .object({
    enabled: z.boolean(),
    promptKey: z.string().trim().min(1).max(120),
    timeoutMs: z.int().min(250).max(30_000),
  })
  .strict();
export type SearchNaturalLanguage = z.infer<typeof SearchNaturalLanguageSchema>;

/**
 * `search.voice` — `POST /search/voice`.
 *
 * `maxBytes` is a product rule rather than a resource bound: it is how long a
 * person may speak, and a deployment paying per minute of audio may want it
 * shorter than one that does not. The *format* list is not here — it is
 * `upload.allowed_audio_mime_types`, the platform's one statement of what its
 * own recorders emit, and a second list would drift the first time a phone OS
 * changed container.
 *
 * `language` is a BCP-47 tag or `null` for "let the provider decide". Stating
 * it improves accuracy materially, and getting it wrong is worse than not
 * stating it, which is why the default is `null` rather than a guess at the
 * market.
 */
/**
 * The largest recording `search.voice.maxBytes` may allow, and so the most the
 * route ever reads into memory: multer stops the upload at this size before the
 * configured limit is consulted (TASK-109a2, ASVS 12.1.1).
 */
export const SEARCH_VOICE_MAX_BYTES_CEILING = 25 * 1_024 * 1_024;

export const SearchVoiceSchema = z
  .object({
    enabled: z.boolean(),
    maxBytes: z.int().min(1_024).max(SEARCH_VOICE_MAX_BYTES_CEILING),
    timeoutMs: z.int().min(1_000).max(60_000),
    language: z
      .string()
      .trim()
      .regex(/^[a-z]{2,3}(-[A-Za-z0-9]{2,8})*$/u, 'a BCP-47 language tag')
      .nullable(),
  })
  .strict();
export type SearchVoice = z.infer<typeof SearchVoiceSchema>;

/**
 * `search.suggestions` — the type-ahead panel and the trending list.
 *
 * `minSearches` and `trendingMinSearches` are the volume floor on an aggregate
 * about people, in the spirit of `rsvp.insights_min_cohort`: a phrase searched
 * once is far more likely to be one person's than a phrase searched two hundred
 * times, and publishing it would surface a browsing history that
 * `search_query_stats` deliberately does not attribute to anybody.
 *
 * **It is a floor on searches, not on searchers**, and it cannot be otherwise:
 * counting distinct people would mean attributing a query to a person, which is
 * the thing this table is designed not to do. So one determined person clears
 * it. `isPublishableQueryText` is the other half and catches what no count can
 * — an address five hundred people searched for is still an address — and
 * neither is sufficient alone.
 */
export const SearchSuggestionsSettingsSchema = z
  .object({
    enabled: z.boolean(),
    /** Suggestions returned per request, across all three kinds. */
    maxResults: z.int().min(1).max(25),
    /** Shorter prefixes are not answered — every letter typed is a request. */
    minPrefixLength: z.int().min(1).max(10),
    /**
     * How many **searches** a phrase needs before it may be suggested.
     *
     * Searches, not searchers: `search_query_stats` carries no account id in
     * any form, so distinct people cannot be counted and one person searching
     * five times clears a floor of five. It is a volume floor rather than
     * k-anonymity, and the two are in tension on purpose — counting people
     * would mean attributing a query to one.
     */
    minSearches: z.int().min(2).max(10_000),
    /** How many days back the trending list looks. */
    trendingDays: z.int().min(1).max(90),
    trendingMinSearches: z.int().min(2).max(10_000),
    trendingMax: z.int().min(1).max(50),
  })
  .strict();
export type SearchSuggestionsSettings = z.infer<typeof SearchSuggestionsSettingsSchema>;

/**
 * A page of results, plus what the phrase was understood as.
 *
 * An **extension** of `SearchResponseSchema` rather than a field on it, and
 * that is a dependency decision rather than a stylistic one: this file imports
 * `search.ts` and the reverse would be a cycle. It also keeps the promise every
 * client already relies on — an ordinary search's response is byte-for-byte
 * what it was before P83b, and `interpreted` appears only on the request that
 * asked for a sentence to be read.
 *
 * `.nullish()` rather than required, so a client parsing with this schema
 * accepts the plain response too.
 */
export const InterpretedSearchResponseSchema = SearchResponseSchema.extend({
  interpreted: SearchInterpretationSchema.nullish(),
});
export type InterpretedSearchResponse = z.infer<typeof InterpretedSearchResponseSchema>;

/** What the parse is told exists, so it can drop everything else. */
export interface SearchInterpretationCatalogue {
  /** Category **slugs** a model may name → the id a filter takes. */
  readonly categorySlugs: ReadonlyMap<string, string>;
  /** Location names, lower-cased, → the id. */
  readonly locationNames: ReadonlyMap<string, string>;
}

/**
 * Read a model's answer, keeping only what the platform actually has.
 *
 * The `QA-1` citation rule applied to filters. A model asked for a category
 * will occasionally answer with a plausible one — "italian" where the taxonomy
 * calls it "italian-restaurant", or a category this deployment simply does not
 * carry — and a filter built from it matches nothing while looking exactly like
 * a filter the reader chose. So the model names **slugs and names**, never ids
 * it would have to invent, and every one is resolved against the catalogue:
 * what resolves is kept, what does not is dropped, and `inferred` names only
 * what survived.
 *
 * A completion that is not an object, or whose `text` is missing, is `null` —
 * one value for "prose instead of JSON", "an empty answer" and "a shape this
 * build does not know", because there is nothing a caller could do differently
 * about any of them.
 *
 * It never throws: the caller is a search that must still answer.
 */
export function readSearchInterpretation(
  raw: unknown,
  catalogue: SearchInterpretationCatalogue,
): SearchInterpretation | null {
  if (typeof raw !== 'object' || raw === null || Array.isArray(raw)) return null;
  const input = raw as Record<string, unknown>;

  const text = typeof input['text'] === 'string' ? input['text'].trim() : null;
  if (text === null) return null;

  const inferred: string[] = [];
  const draft: Record<string, unknown> = { text };

  const categoryIds = resolveAll(input['categories'], (slug) =>
    catalogue.categorySlugs.get(normaliseSearchText(slug)),
  );
  if (categoryIds.length > 0) {
    draft['categoryIds'] = categoryIds.slice(0, 10);
    inferred.push('categoryIds');
  }

  const locationIds = resolveAll(input['location'], (name) =>
    catalogue.locationNames.get(normaliseSearchText(name)),
  );
  const locationId = locationIds[0];
  if (locationId !== undefined) {
    draft['locationId'] = locationId;
    inferred.push('locationId');
  }

  const types = keepKnown(input['types'], SearchEntityTypeSchema);
  if (types.length > 0) {
    draft['types'] = types;
    inferred.push('types');
  }

  if (input['openNow'] === true) {
    draft['openNow'] = true;
    inferred.push('openNow');
  }

  const priceLevels = keepKnown(input['priceLevels'], PriceLevelSchema);
  if (priceLevels.length > 0) {
    draft['priceLevels'] = priceLevels;
    inferred.push('priceLevels');
  }

  const minRating = input['minRating'];
  if (typeof minRating === 'number' && minRating > 0 && minRating <= 5) {
    draft['minRating'] = minRating;
    inferred.push('minRating');
  }

  const formats = keepKnown(input['formats'], EventFormatSchema);
  if (formats.length > 0) {
    draft['formats'] = formats;
    inferred.push('formats');
  }

  const timesOfDay = keepKnown(input['timesOfDay'], TimeOfDayBandSchema);
  if (timesOfDay.length > 0) {
    draft['timesOfDay'] = timesOfDay;
    inferred.push('timesOfDay');
  }

  draft['inferred'] = inferred;

  const parsed = SearchInterpretationSchema.safeParse(draft);
  if (!parsed.success) return null;
  // Nothing understood and nothing left to search on is not an interpretation;
  // a caller handed this would run the original phrase anyway.
  if (parsed.data.inferred.length === 0 && parsed.data.text.length === 0) return null;
  return parsed.data;
}

/** A string or an array of strings, each mapped through the catalogue; misses dropped. */
function resolveAll(value: unknown, resolve: (name: string) => string | undefined): string[] {
  const names = typeof value === 'string' ? [value] : Array.isArray(value) ? value : [];
  const resolved: string[] = [];
  for (const name of names) {
    if (typeof name !== 'string') continue;
    const id = resolve(name);
    if (id !== undefined && !resolved.includes(id)) resolved.push(id);
  }
  return resolved;
}

/** The members of a list a closed schema recognises, deduplicated, misses dropped. */
function keepKnown<T>(value: unknown, schema: z.ZodType<T>): T[] {
  const entries = Array.isArray(value) ? value : value === undefined ? [] : [value];
  const kept: T[] = [];
  for (const entry of entries) {
    const parsed = schema.safeParse(entry);
    if (parsed.success && !kept.includes(parsed.data)) kept.push(parsed.data);
  }
  return kept;
}

/**
 * Apply an interpretation under what the caller already said.
 *
 * **Explicit always wins.** A reader who removed the "open now" chip and
 * searched again must not have it inferred back, and a client that sets
 * `types=event` is stating something the phrase cannot override. So a field the
 * caller supplied is left exactly as it is and the interpretation contributes
 * only where the query was silent — which also makes the merge idempotent, so
 * re-running a page of results cannot drift.
 *
 * Returns a plain record for `SearchQuerySchema` to validate, because the merge
 * has no business deciding whether the combination is legal: a phrase that
 * infers a distance sort with nowhere to measure from is a 400 from the schema
 * every client already applies.
 */
export function mergeInterpretation(
  query: Readonly<Record<string, unknown>>,
  interpretation: SearchInterpretation,
): Record<string, unknown> {
  const { text, inferred: _inferred, ...filters } = interpretation;
  const merged: Record<string, unknown> = { ...query };

  for (const [key, value] of Object.entries(filters)) {
    if (value === undefined) continue;
    if (merged[key] === undefined) merged[key] = value;
  }

  // `q` is the residual, and it replaces the phrase that was interpreted —
  // leaving the whole sentence in would make the text clause score every
  // document that happens to contain "near" or "open".
  if (text.length > 0) merged['q'] = text;
  else delete merged['q'];

  return merged;
}

/*
 * ---------------------------------------------------------------------------
 * Suggestions and trending — feature map §5 row 2
 * ---------------------------------------------------------------------------
 */

/** Where one suggestion came from, which is also how a client labels it. */
export const SEARCH_SUGGESTION_KINDS = ['query', 'category', 'entity'] as const;
export const SearchSuggestionKindSchema = z.enum(SEARCH_SUGGESTION_KINDS);
export type SearchSuggestionKind = z.infer<typeof SearchSuggestionKindSchema>;

/**
 * One suggestion.
 *
 * A `query` suggestion carries no id: it is a phrase a population searched for,
 * not a row, and attaching one would imply a destination the platform has not
 * decided on. A `category` or `entity` suggestion carries the id its chip
 * filters by, so tapping it is a filter rather than a second text search.
 */
export const SearchSuggestionSchema = z
  .object({
    text: z.string(),
    kind: SearchSuggestionKindSchema,
    /** The category or entity this names; `null` for a bare phrase. */
    id: IdSchema.nullable(),
    /** The index an `entity` suggestion lives in; `null` otherwise. */
    entityType: SearchEntityTypeSchema.nullable(),
  })
  .strict();
export type SearchSuggestion = z.infer<typeof SearchSuggestionSchema>;

export const SearchSuggestionsSchema = z
  .object({ suggestions: z.array(SearchSuggestionSchema) })
  .strict();
export type SearchSuggestions = z.infer<typeof SearchSuggestionsSchema>;

/** One trending phrase, and how many searches put it there. */
export const SearchTrendingTermSchema = z
  .object({ text: z.string(), searches: z.int().positive() })
  .strict();
export type SearchTrendingTerm = z.infer<typeof SearchTrendingTermSchema>;

export const SearchTrendingSchema = z
  .object({
    /** The window the counts cover, inclusive, so a client can say "this week". */
    from: z.iso.date(),
    to: z.iso.date(),
    terms: z.array(SearchTrendingTermSchema),
  })
  .strict();
export type SearchTrending = z.infer<typeof SearchTrendingSchema>;

/**
 * Whether a phrase somebody typed may be shown back to other people.
 *
 * A search box is where people paste an address, a phone number, an email and
 * their own name, and `search_query_stats` counts every phrase without an
 * account attached — which makes it safe to *count* and not safe to *publish*.
 * A minimum number of distinct searches is the other half of the rule and lives
 * with the query that reads the table; this is the half that no count can fix,
 * because a phone number searched for by two hundred people is still a phone
 * number.
 *
 * Implemented by asking the platform's own scrubber: if redacting would change
 * the phrase, the phrase contains something the scrubber recognises as personal
 * and it never reaches a suggestion list. Deliberately conservative — a
 * business genuinely called "24/7" losing its place in a trending list costs
 * nobody anything.
 */
export function isPublishableQueryText(text: string): boolean {
  const trimmed = text.trim();
  if (trimmed.length === 0) return false;
  return !scrubPii(trimmed).scrubbed;
}

/*
 * ---------------------------------------------------------------------------
 * Voice search — feature map §5 row 3 ("speech provider")
 * ---------------------------------------------------------------------------
 */

/**
 * What `POST /search/voice` answers.
 *
 * The transcript and, when the deployment also runs natural-language parsing,
 * what it was understood as — so a client records once and gets both, rather
 * than transcribing and then sending the text back for a second model call.
 *
 * `text` may be empty: a recording of silence transcribes to nothing, and that
 * is a result rather than an error. `interpretation` is `null` whenever the
 * parse is off, refused, too slow or understood nothing — the `QA-1` rule that
 * every way of not having an answer collapses to the one a client can render.
 */
export const VoiceSearchResultSchema = z
  .object({
    text: z.string(),
    interpretation: SearchInterpretationSchema.nullable(),
  })
  .strict();
export type VoiceSearchResult = z.infer<typeof VoiceSearchResultSchema>;
