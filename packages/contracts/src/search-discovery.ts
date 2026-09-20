/**
 * `SRCH-4`'s discovery modules — feature map §5 row 6 ("Personalized results,
 * Recommended, Hot & New, Popular, \"People also search for\", suggested
 * events/groups/interests, \"Near you\""), §38 ("ranking/recommendation/ad
 * weights"); PDD §11; ADR-094.
 *
 * `search-ranking.ts` is the administrator's ordering of a search somebody
 * typed. This is the set of **shelves** a reader browses without typing
 * anything, and the two are deliberately different things: a search has words
 * and a relevance score to modulate, and a shelf has neither.
 *
 * ## One shelf is a pool and an order, and the pool is what its name promises
 *
 * Every shelf here is a *selection* — "things that are new", "things near you",
 * "things enough people have been to" — and the administrator's weights decide
 * the order **within** it. That split is the whole design, and it is what keeps
 * a shelf honest: turning `popularity` up cannot turn Hot & New into Popular,
 * because Hot & New is not a sort, it is a filter. {@link DISCOVERY_SHELF_TYPES}
 * and the pool predicates in `apps/api` are the filter; `recommendation.weights`
 * is the order.
 *
 * The alternative — each shelf pinning its own term at weight one and the
 * administrator's weights adding to it — reads better on a fresh deployment and
 * loses the shelf's identity the moment anybody tunes anything. Confirmed with
 * the user before implementation; ADR-094 §2 has both.
 *
 * ## What the pools are measured against is `ranking.scales`, and not a new key
 *
 * "New" is `recencyScaleDays`, "near" is `locationScaleKm`, "popular" is
 * `popularityReference`. They are already catalogued, already `region`-scoped
 * and already documented with exactly those meanings — the scales file calls
 * ninety days "a quarter, after which 'new' has stopped meaning anything to a
 * reader" and fifty reviews "a listing people have actually been to".
 *
 * A second set of numbers would be two answers to one question in one market,
 * which is the argument that already made `locationScaleKm` equal to
 * `feed.proximity_radius_km`. So a discovery pool reads a key named `ranking.*`
 * and that is deliberate rather than untidy.
 *
 * ## What is deliberately not here
 *
 * **No OpenSearch body**, for `search-ranking.ts`' reason — there is only ever
 * one implementation of the ordering and it is Lucene's, so a copy of it in
 * this package could not be applied to anything and could only ever disagree
 * with the thing that decides the order. What crosses the wire is the shelf
 * names, the entity types each draws from, the weights and the seed.
 *
 * **No per-shelf weights.** §5 row 6 names one list of terms for "Ranking/
 * recommendation models & weights" and §38 lists the three weight keys side by
 * side. One vocabulary for both, so an administrator learns it once — see
 * {@link RecommendationWeightsSchema}.
 */

import { z } from 'zod';

import { SearchResultCardSchema, type SearchEntityType } from './search.js';
import {
  SEARCH_RANKING_TERMS,
  SearchRankingWeightsSchema,
  type SearchRankingWeights,
} from './search-ranking.js';
import { IdSchema } from './primitives.js';

/*
 * ---------------------------------------------------------------------------
 * The shelves
 * ---------------------------------------------------------------------------
 */

/**
 * The shelves, named for feature map §5 row 6 and in its order.
 *
 * Six of the row's eight names are here. The other two are not shelves of
 * result cards and have their own shapes and their own routes:
 * "suggested interests" answers taxonomy topics ({@link SuggestedInterestSchema})
 * and "People also search for" answers phrases ({@link RelatedQuerySchema}).
 * Forcing all three into one polymorphic response would mean a client parsing a
 * union to find out what it asked for.
 *
 * "Personalized results", the row's first name, is not a shelf either: it is
 * `/search` ranked by `ranking.weights`, which P83c built.
 */
export const DISCOVERY_SHELVES = [
  'recommended',
  'hot_and_new',
  'popular',
  'near_you',
  'suggested_events',
  'suggested_groups',
] as const;

export type DiscoveryShelfKey = (typeof DISCOVERY_SHELVES)[number];
export const DiscoveryShelfKeySchema = z.enum(DISCOVERY_SHELVES);

/**
 * Which indexes each shelf draws from.
 *
 * Data rather than a branch, so the admin console and the tests read the same
 * table the query builder does.
 *
 * **`popular` names three types and not four**, and the omission is `event`:
 * the index carries `reviewCount` and `memberCount` and an event has neither,
 * so an event could never satisfy a popularity floor however many people came.
 * Including it would put a type in the shelf's vocabulary that can never appear
 * in the shelf — PRD §12 q575. What it would take is the same change q572
 * describes for `engagement`: a count on `SearchDocument`, supplied by the
 * module that owns the rows, and a rebuild.
 */
export const DISCOVERY_SHELF_TYPES: Readonly<
  Record<DiscoveryShelfKey, readonly SearchEntityType[]>
> = Object.freeze({
  recommended: Object.freeze(['business', 'product', 'group', 'event']),
  hot_and_new: Object.freeze(['business', 'product', 'group', 'event']),
  popular: Object.freeze(['business', 'product', 'group']),
  near_you: Object.freeze(['business', 'product', 'group', 'event']),
  suggested_events: Object.freeze(['event']),
  suggested_groups: Object.freeze(['group']),
}) as Readonly<Record<DiscoveryShelfKey, readonly SearchEntityType[]>>;

/**
 * Why a shelf came back empty, where the reason is not "nothing matched".
 *
 * One value today. "Near you" needs a point and a request may not carry one —
 * a logged-out visitor who has not granted location, or a caller the edge could
 * not place — and a reader shown an empty shelf has no way to tell that from a
 * neighbourhood with nothing in it. A surface renders the first as a prompt and
 * the second as a sentence, so the response has to distinguish them.
 *
 * `null` means the shelf was drawn: an empty `items` then genuinely means
 * nothing matched.
 */
export const DiscoveryUnavailableReasonSchema = z.enum(['location_required']);
export type DiscoveryUnavailableReason = z.infer<typeof DiscoveryUnavailableReasonSchema>;

export const DiscoveryShelfSchema = z
  .object({
    key: DiscoveryShelfKeySchema,
    items: z.array(SearchResultCardSchema),
    unavailableReason: DiscoveryUnavailableReasonSchema.nullable(),
  })
  .strict();
export type DiscoveryShelf = z.infer<typeof DiscoveryShelfSchema>;

export const DiscoveryResponseSchema = z
  .object({
    shelves: z.array(DiscoveryShelfSchema),
    /**
     * The day this draw is seeded by, `YYYY-MM-DD` in UTC.
     *
     * On the wire because it is the honest answer to "why did I see the same
     * things twice": with no weights set a shelf is a stable daily selection,
     * and a reader refreshing within a day is *supposed* to see the same
     * order. It is also what lets a cache be keyed correctly by a surface that
     * wants one.
     */
    seedDay: z.string().regex(/^\d{4}-\d{2}-\d{2}$/u),
  })
  .strict();
export type DiscoveryResponse = z.infer<typeof DiscoveryResponseSchema>;

/*
 * ---------------------------------------------------------------------------
 * Suggested interests
 * ---------------------------------------------------------------------------
 */

/**
 * One topic a reader might want, with how many searchable rows carry it.
 *
 * Taxonomy **topics** and not the profile's `interests` catalogue, for PRD §12
 * q573's reason: they are two vocabularies with no mapping between them, and
 * guessing that a topic slug equals an interest key would suggest on a
 * coincidence. The count is the population figure that justified the
 * suggestion, and it is a count of *rows*, never of people.
 */
export const SuggestedInterestSchema = z
  .object({
    topicId: IdSchema,
    slug: z.string().min(1),
    label: z.string().min(1),
    documentCount: z.int().nonnegative(),
  })
  .strict();
export type SuggestedInterest = z.infer<typeof SuggestedInterestSchema>;

export const SuggestedInterestsResponseSchema = z
  .object({ interests: z.array(SuggestedInterestSchema) })
  .strict();
export type SuggestedInterestsResponse = z.infer<typeof SuggestedInterestsResponseSchema>;

/*
 * ---------------------------------------------------------------------------
 * "People also search for"
 * ---------------------------------------------------------------------------
 */

/**
 * One phrase related to another, and how strongly.
 *
 * **The relation is "finds similar things", not "was searched by the same
 * person"** — and the difference is worth stating on the type, because the
 * shelf's name promises the second. `search_query_stats` carries no account id
 * and no session id, by the design PRD §12 q67 records, so nothing in this
 * platform can say two phrases were typed by one reader. Building that would
 * mean starting a browsing history where there deliberately is none.
 *
 * So `score` is the overlap between what the two phrases *find*: two phrases
 * are related when the documents they return are largely the same documents.
 * It is computed from rows that are already public, needs no personal data and
 * therefore needs no erasure contributor. Confirmed with the user before
 * implementation; ADR-094 §4, PRD §12 q574.
 *
 * In `[0, 1]`: a Jaccard overlap of the two phrases' top documents.
 */
export const RelatedQuerySchema = z
  .object({
    text: z.string().min(1).max(200),
    score: z.number().gt(0).max(1),
  })
  .strict();
export type RelatedQuery = z.infer<typeof RelatedQuerySchema>;

export const RelatedQueriesResponseSchema = z
  .object({
    /** The phrase asked about, normalised the way the aggregate stores it. */
    query: z.string(),
    related: z.array(RelatedQuerySchema),
  })
  .strict();
export type RelatedQueriesResponse = z.infer<typeof RelatedQueriesResponseSchema>;

/*
 * ---------------------------------------------------------------------------
 * The weights
 * ---------------------------------------------------------------------------
 */

/**
 * `recommendation.weights` — deliberately the **same six terms** as
 * `ranking.weights`, and deliberately the same schema object.
 *
 * Feature map §5 row 6 gives the Super Admin one list — "Ranking/recommendation
 * models & weights (location, interest, date, popularity, engagement, quality,
 * sponsorship)" — for both, and §38 lists "ranking/recommendation/ad weights"
 * as one central setting. Nothing in any document says the recommendation terms
 * differ from the ranking ones, and inventing a second vocabulary would mean an
 * administrator learning two names for one idea and a reviewer having two
 * places to check what `popularity` means.
 *
 * Sharing the schema *object* rather than restating its fields is what makes
 * that true mechanically: `engagement` is refused in both places for one
 * reason (PRD §12 q572 — nothing on `SearchDocument` counts what people do with
 * a row), and a seventh term can only ever be added to both at once.
 *
 * The two keys stay separate because the **numbers** are a different judgement:
 * a market may well want proximity to decide a shelf and relevance to decide a
 * search. What they must not be is two vocabularies.
 */
export const RecommendationWeightsSchema = SearchRankingWeightsSchema;
export type RecommendationWeights = SearchRankingWeights;

/** The six term names — `SEARCH_RANKING_TERMS`, for the reason above. */
export const RECOMMENDATION_TERMS = SEARCH_RANKING_TERMS;

/*
 * ---------------------------------------------------------------------------
 * The nightly related-query build
 * ---------------------------------------------------------------------------
 */

/**
 * The bounds the "People also search for" build runs under.
 *
 * Every field is an **operational bound** rather than an ordering, which is why
 * this key ships working values where `recommendation.weights` ships none —
 * `search.hybrid`'s `knnK` and `paginationDepth` are the precedent, and
 * `ranking.scales`' argument is the same one: a bound cannot invent an order.
 *
 * `enabled: true` with an empty table is a correct state: the route answers no
 * related phrases until the job has run once.
 */
export const RecommendationRelatedSettingsSchema = z
  .object({
    enabled: z.boolean(),
    /**
     * How many published phrases one build considers.
     *
     * The build runs one search per phrase, so this is the cost of a run, and
     * the phrases are taken most-searched first — the tail of a query log is
     * mostly phrases one person typed once, which is the half the volume floor
     * already refuses to publish.
     */
    phraseLimit: z.int().min(2).max(2_000),
    /** Top documents taken per phrase; the overlap is measured over these. */
    sampleSize: z.int().min(5).max(200),
    /** The smallest overlap that counts as related at all. */
    minOverlap: z.number().gt(0).max(1),
    /** Related phrases stored, and returned, per phrase. */
    maxPerQuery: z.int().min(1).max(25),
  })
  .strict();
export type RecommendationRelatedSettings = z.infer<typeof RecommendationRelatedSettingsSchema>;

export const DEFAULT_RECOMMENDATION_RELATED_SETTINGS: RecommendationRelatedSettings = Object.freeze(
  {
    enabled: true,
    phraseLimit: 200,
    sampleSize: 50,
    minOverlap: 0.1,
    maxPerQuery: 8,
  },
);

/*
 * ---------------------------------------------------------------------------
 * The rules two readers apply
 * ---------------------------------------------------------------------------
 */

/**
 * The seed a shelf is shuffled by when no weight is set.
 *
 * A 31-bit non-negative integer, FNV-1a over `shelf:region:day` — the algorithm
 * `shuffleRank` uses, for its reason: what a seed has to be is *identical
 * everywhere*, and a named 32-bit algorithm is while `Math.random()` seeded by
 * hand is not. It reaches OpenSearch as `random_score.seed` beside
 * `field: 'id'`, which is what makes the draw reproducible rather than merely
 * random.
 *
 * **The shelf is part of it**, and that is not decoration: a listing that is
 * both new and nearby would otherwise sit at the same relative position in Hot
 * & New and in Near you, and two shelves on one page would visibly agree.
 *
 * **The viewer is not part of it.** With no weights set there is no
 * personalisation to express — a stated lever with no stated value is inert,
 * the argument PRD §12 q391 records for Discover's compatibility weights — so
 * a shuffled shelf is a *daily selection for a market*, not a personal one, and
 * saying so is better than seeding on an account and calling it Recommended.
 * PRD §12 q576.
 *
 * The separator matters for `shuffleRank`'s reason: without one, shelf `ab` in
 * region `c` and shelf `a` in region `bc` would seed identically. A colon is
 * safe as one because a shelf key is `[a-z_]+`, a region is two letters and a
 * day is `YYYY-MM-DD`.
 */
export function discoverySeedOf(shelf: DiscoveryShelfKey, region: string, day: string): number {
  const input = `${shelf}:${region}:${day}`;
  let hash = 0x81_1c_9d_c5;

  for (let index = 0; index < input.length; index += 1) {
    hash ^= input.codePointAt(index) ?? 0;
    hash = Math.imul(hash, 0x01_00_01_93);
  }

  // `>>> 1` after `>>> 0` keeps it inside a signed 32-bit integer, because the
  // seed is serialised into JSON for OpenSearch and a value above 2^31-1 is a
  // number the cluster reads as a long where it expects an int.
  return (hash >>> 0) >>> 1;
}

/**
 * The UTC day a draw is seeded by.
 *
 * UTC and not the region's zone, unlike `discoverDayOf` in `dating.ts`. A
 * Discover set is *promised* to refresh at nine in the morning where the reader
 * is, so its day has to be local. Nothing promises anything about when a shelf
 * changes, and a local day would mean a shelf in a two-zone market drawing two
 * different selections for one region on one afternoon — two answers to one
 * question again, for a rotation nobody asked to be local.
 */
export function discoverySeedDay(now: Date): string {
  return now.toISOString().slice(0, 10);
}

/**
 * How strongly two phrases are related, from the documents each one finds.
 *
 * Jaccard: the size of the intersection over the size of the union. Over
 * *intersection alone* because a phrase that finds three documents and a phrase
 * that finds fifty are not related by the three they share — the denominator is
 * what keeps a very broad phrase from being related to everything, which is the
 * failure mode of a raw overlap count on a query log.
 *
 * Pure and in contracts because the nightly build applies it and the test that
 * proves the shelf means what it says applies it too. `0` for two empty sets,
 * which the caller drops rather than storing.
 */
export function queryOverlapScore(left: readonly string[], right: readonly string[]): number {
  if (left.length === 0 || right.length === 0) return 0;

  const leftSet = new Set(left);
  const rightSet = new Set(right);
  let shared = 0;
  for (const id of leftSet) if (rightSet.has(id)) shared += 1;
  if (shared === 0) return 0;

  return shared / (leftSet.size + rightSet.size - shared);
}
