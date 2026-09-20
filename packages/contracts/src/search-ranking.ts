/**
 * `SRCH-4` — the administrator's ranking weights (feature map §5 row 6
 * "Ranking/recommendation models & weights (location, interest, date,
 * popularity, engagement, quality, sponsorship)", §38 "ranking/recommendation/
 * ad weights"; PDD §11; ADR-093).
 *
 * Separate from `search.ts` for the reason `search-semantic.ts` is: that file
 * is the query a caller sends and the card it gets back, parsed by every client
 * on every search. This is a rule only two readers ever apply — the API that
 * ranks with it and the Super Admin form that edits it.
 *
 * ## The weights are the whole of it, and the *shape* of the formula is not here
 *
 * `search-semantic.ts` keeps `hybridNormalizationWeights` and deliberately no
 * OpenSearch body, because "an index query is not a wire contract". The same
 * line runs through this file, and it is worth stating because the masonry feed
 * draws it somewhere else: `scoreMasonryCandidate` *is* in `@jeiger/contracts`,
 * because `apps/api` ranks a pool it read from Postgres and `/admin/feed/rules`
 * previews the same arithmetic — two implementations of one formula would make
 * the preview a lie.
 *
 * Here there is only ever **one** implementation, and it is OpenSearch's. The
 * six terms are `function_score` functions, evaluated per document inside the
 * cluster; a copy of the arithmetic in this package could not be applied to
 * anything and could only ever disagree with the thing that actually decides
 * the order. So what crosses the wire is the weights, the scales and the
 * vocabulary — and `apps/api`'s `query-builder.ts`, which is pure and tested
 * without a cluster, is where the functions are built.
 *
 * ## Six terms, not seven — `engagement` has nothing to weigh
 *
 * §5 names seven. Six of them have a signal in the documents the indexer writes
 * today: a place, the taxonomy, a date, a review count or a member count, a
 * rating, and paid placement. **`engagement` has none.** Nothing in
 * `SearchDocument` counts what people *do* with a row — the masonry feed's
 * `likes + wishlists + createEvents` is a `product_stats` read that never
 * reaches the index, and a group's discussions and an event's RSVPs are not
 * there either.
 *
 * So the schema is `.strict()` and has no `engagement` key, which means an
 * administrator who writes one is told the field does not exist. The
 * alternative — catalogue it and let it weigh a field nobody writes — is a
 * lever that does nothing whatever it is set to, and a lever that lies is worse
 * than a missing one. What it would take is written down in PRD §12 q572: an
 * `engagement` number on `SearchDocument`, supplied by each document source
 * (only the owning module knows what engagement means for its row), gated on
 * the running index's mapping the way `embedding` already is — so turning it on
 * is a rebuild, not a toggle.
 *
 * ## Weights have no default; scales do
 *
 * `ranking.weights` is in `CONFIG_KEYS_WITHOUT_DEFAULT` and stays there: no
 * document states a number, and unlike `HOME-1` — which fixes the masonry's
 * shipped ordering in words, and is why `feed.masonry_weights` *can* have an
 * honest default — `SRCH-1` says nothing about what order results come back in
 * beyond the sorts a caller names. With no row, no `function_score` is built at
 * all and a search is scored exactly as it was before P83c.
 *
 * `ranking.scales` does have working defaults, and the argument is
 * `feed.freshness_half_life_hours`': a scale says *what counts as a full mark*,
 * not how much the mark is worth, so while every weight is zero no scale can
 * change a single result. They sit there, catalogued and inert, until an
 * operator turns a weight up.
 */

import { z } from 'zod';

/*
 * ---------------------------------------------------------------------------
 * The weights
 * ---------------------------------------------------------------------------
 */

/**
 * The six ranking terms, named for feature map §5's list.
 *
 * `.strict()` and every field required, the `MasonryWeightsSchema` rule: a
 * partial weight map means a missing term silently weighing zero, which is a
 * ranking change nobody wrote down. An administrator who wants a term off
 * writes `0`.
 *
 * The ceiling is 100 rather than 1 so the weights can be whole numbers
 * ("sponsorship is worth three times quality") without anybody normalising them
 * by hand. Only the ratios between them affect the order — with one exception
 * worth knowing about, which is that the *sum* decides how far the ranking can
 * move a text search: a document's score is its relevance multiplied by
 * `1 + Σ wᵢ·tᵢ`, so six weights of 1 can at most sextuple a score and six
 * weights of 100 can move anything past anything.
 */
export const SearchRankingWeightsSchema = z
  .object({
    /** Distance from where the caller is searching. Zero for a search with no point. */
    location: z.number().min(0).max(100),
    /** Whether the result carries a category or topic this viewer has shown affinity for. */
    interest: z.number().min(0).max(100),
    /** How soon an event starts, or how recently anything else appeared. */
    date: z.number().min(0).max(100),
    /** How many people have reviewed a listing, or joined a group. */
    popularity: z.number().min(0).max(100),
    /** The `REV-1` rating, over `review.rating_scale_max`. */
    quality: z.number().min(0).max(100),
    /** `masonry.featured.buy` — paid placement, and *not* `SRCH-5`'s pinned slots. */
    sponsorship: z.number().min(0).max(100),
  })
  .strict();
export type SearchRankingWeights = z.infer<typeof SearchRankingWeightsSchema>;

/** The six term names, for iteration and for the Super Admin's form. */
export const SEARCH_RANKING_TERMS = [
  'location',
  'interest',
  'date',
  'popularity',
  'quality',
  'sponsorship',
] as const satisfies readonly (keyof SearchRankingWeights)[];

export type SearchRankingTerm = (typeof SEARCH_RANKING_TERMS)[number];

/*
 * ---------------------------------------------------------------------------
 * The scales
 * ---------------------------------------------------------------------------
 */

/**
 * What counts as a full mark for each term that has a unit.
 *
 * Separate from the weights for the reason `MasonryRankingPlan`'s three scales
 * are: changing `recencyScaleDays` from a week to a month does not change how
 * much recency matters, only what "recent" means. Three of the six terms need
 * no scale at all — `interest` and `sponsorship` are yes/no, and `quality` is
 * divided by `review.rating_scale_max`, which is already a catalogued rule and
 * must not be restated here.
 *
 * Every one of them is a **decay scale** in OpenSearch's sense: the distance,
 * age or count at which the term has fallen to half. Half rather than zero,
 * because a Gaussian decay never reaches zero and a listing twice as far away
 * as the scale should still be findable — a linear term that hits zero makes
 * everything past it indistinguishable, which is how a result list stops
 * moving.
 */
export const SearchRankingScalesSchema = z
  .object({
    /** Kilometres at which the location term has halved. */
    locationScaleKm: z.number().positive().max(20_037),
    /** Days from now at which an event's date term has halved. */
    upcomingScaleDays: z.number().positive().max(3_650),
    /** Days since creation at which a non-event's date term has halved. */
    recencyScaleDays: z.number().positive().max(3_650),
    /**
     * The review or member count at which the popularity term reaches 1.
     *
     * A reference rather than a ceiling: the term is `log1p(count) /
     * log1p(reference)`, so it keeps growing past the reference — slowly. Ten
     * times the reference is roughly one and a half marks rather than ten, and
     * that is the point of the logarithm: the difference between 0 and 50
     * reviews says far more about a listing than the difference between 1,000
     * and 1,050.
     */
    popularityReference: z.number().positive().max(10_000_000),
  })
  .strict();
export type SearchRankingScales = z.infer<typeof SearchRankingScalesSchema>;

/**
 * The scales as they ship.
 *
 * Fifty kilometres is `feed.proximity_radius_km`'s metropolitan area, and the
 * reason it is the same number is that it is the same judgement about the same
 * markets. Thirty days is a month of diary; ninety days is a quarter, after
 * which "new" has stopped meaning anything to a reader. Fifty reviews is a
 * listing people have actually been to.
 *
 * None of them can change a result while every weight is zero, which is why
 * they may have defaults at all where the weights may not.
 */
export const DEFAULT_SEARCH_RANKING_SCALES: SearchRankingScales = Object.freeze({
  locationScaleKm: 50,
  upcomingScaleDays: 30,
  recencyScaleDays: 90,
  popularityReference: 50,
});

/*
 * ---------------------------------------------------------------------------
 * The one rule
 * ---------------------------------------------------------------------------
 */

/**
 * Whether these weights would change any ordering at all.
 *
 * `hybridUsesVector`'s sibling, and it exists for the same kind of reason: a
 * `function_score` whose every function is weighted zero is not a no-op that
 * costs nothing. It multiplies every score by exactly 1, so the *ordering* is
 * unchanged — but the cluster still evaluates six functions per candidate
 * document on the hottest read path in the system, and `fingerprintOf` would
 * still carry a ranking signature that changes whenever a scale is edited, so
 * an administrator nudging an inert number would invalidate every open cursor.
 *
 * Both are avoided by not building the wrapper at all when nothing is weighted,
 * which is also exactly the state a deployment with no `ranking.weights` row is
 * in.
 */
export function rankingUsesSignals(
  weights: SearchRankingWeights | null,
): weights is SearchRankingWeights {
  if (weights === null) return false;
  return SEARCH_RANKING_TERMS.some((term) => weights[term] > 0);
}
