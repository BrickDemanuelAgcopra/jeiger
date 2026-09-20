/**
 * `SRCH-4` — the administrator's weights, as an OpenSearch `function_score`
 * (PDD §11; feature map §5 row 6; ADR-093).
 *
 * Pure functions, for `query-builder.ts`' reason: the whole of "what does this
 * set of weights mean" is then testable without a cluster, a container or a
 * Nest graph, and the test can read the body it asserts against. Everything
 * needing I/O — the config rows, the viewer's affinity, the resolved point —
 * arrives in {@link SearchRankingPlan}, which `SearchService` assembles.
 *
 * Five things about this query shape were **established against the 3.8
 * cluster** rather than remembered, and every one of them changed the code.
 *
 * ## 1. A decay function on a document that lacks the field scores **1.0**
 *
 * Not zero, and not "excluded": full marks. A product, a group and an event
 * have no `location`, so an unguarded `gauss` on it would score every one of
 * them exactly as highly as a business on the caller's doorstep — a proximity
 * term that rewards having no address. Every decay function here therefore
 * carries a `filter` naming the field it reads, which turns "cannot be
 * answered" into **no contribution**: the `MasonryCandidate.distanceKm === null`
 * posture, which is `EntitlementContext`'s "a dimension the context cannot
 * answer does not match", inverted because this is a ranking rather than a gate.
 *
 * ## 2. …but a guard only works while **some** function matches
 *
 * With every function filtered out, `function_score` falls back to a neutral
 * `1.0` for that document — so the guard from (1) appeared to do nothing until
 * a function that always matches was added beside it. That is what
 * {@link BASE_FUNCTION} is, and it is load-bearing twice over: it makes the
 * combined multiplier exactly `1 + Σ wᵢ·tᵢ` rather than `Σ wᵢ·tᵢ`, and it
 * guarantees the fallback can never fire.
 *
 * ## 3. `field_value_factor` does **not** have that problem
 *
 * Given `missing: 0` it scores a document lacking the field at zero, which is
 * what it should be. So `popularity` and `quality` need no guard, and the
 * asymmetry with the decay functions is a property of OpenSearch rather than a
 * style choice here.
 *
 * ## 4. A filter-only query scores **0.0**, so `boost_mode` cannot be constant
 *
 * `SRCH-1`'s browse — a category, a place, no words — is a `bool` with only
 * `filter` clauses, and every hit scores exactly zero. `boost_mode: 'multiply'`
 * would multiply the administrator's whole ranking by nothing and produce a
 * page ordered by document id. So the mode is decided by whether the search has
 * text, and the rule is one sentence: **with words, the terms modulate
 * relevance; without words there is no relevance, and the terms are the order.**
 *
 * Multiplying rather than adding whenever there *is* relevance is the other
 * half of ADR-092 §1's argument. BM25 is unbounded and these terms are bounded
 * in `[0, 1]`, so adding them would make the weights mostly decorative on a
 * strong text match and decisive on a weak one — the same trap that made a
 * `knn` clause with boosts the wrong shape for the semantic blend. A multiplier
 * is scale-free: it says "three times as good", which means the same thing at
 * every score.
 *
 * ## 5. `function_score` cannot wrap a `hybrid` query, but *can* be a sub-query
 *
 * OpenSearch refuses the first outright — "hybrid query must be a top level
 * query and cannot be wrapped into other queries" — and its own message
 * suggests replacing the `hybrid` with a `bool`, which is exactly the shape
 * ADR-092 rejected. So a semantic search carries the ranking on **each of its
 * two sub-queries** instead (`buildHybridBody`), which was verified to reorder
 * results through the normalization processor.
 *
 * One consequence is worth knowing before tuning anything: `min_max`
 * normalisation rescales each sub-query's scores to `[0, 1]` **per page**, so
 * inside a hybrid search the ranking's effect depends on the spread within the
 * candidate set rather than on the absolute size of the multiplier. The same
 * weights are therefore a stronger lever in `hybrid` mode than in `keyword`
 * mode. That is a real difference rather than a bug, and it is another reason
 * `fingerprintOf` carries the mode.
 */

import { createHash } from 'node:crypto';

import type { SearchRankingScales, SearchRankingWeights } from '@jeiger/contracts';

import type { ViewerAffinity } from './viewer-affinity.registry.js';

/** A point on the earth, in the shape OpenSearch takes it. */
export interface RankingPoint {
  readonly lat: number;
  readonly lon: number;
}

/** Everything the six terms need. Assembled by `SearchService`. */
export interface SearchRankingPlan {
  readonly weights: SearchRankingWeights;
  readonly scales: SearchRankingScales;
  /** `review.rating_scale_max` — the quality term's divisor, never restated here. */
  readonly ratingScaleMax: number;
  /** What this viewer cares about. Empty for a visitor. */
  readonly affinity: ViewerAffinity;
  /** Where the caller is searching from, or null. The location term's origin. */
  readonly point: RankingPoint | null;
  /** The instant the date term decays from. Passed in, never `Date.now()`. */
  readonly now: Date;
  /** A digest of everything above, for the cursor's fingerprint. */
  readonly signature: string;
}

/**
 * The function that always matches.
 *
 * See (2) in the header. Without it a document that matches no weighted
 * function falls back to a neutral 1.0 *instead of* contributing its base, and
 * the multiplier stops being `1 + Σ`.
 */
const BASE_FUNCTION: Record<string, unknown> = Object.freeze({ weight: 1 });

/**
 * The decay a term has fallen to at its scale.
 *
 * OpenSearch's own default, written out because the scales are named for it:
 * `locationScaleKm` means "the distance at which the location term has halved",
 * and that sentence is only true while this is 0.5.
 */
const DECAY_AT_SCALE = 0.5;

/**
 * Wrap a query in the administrator's ranking, or hand it back untouched.
 *
 * `null` for the plan is the shipped state of every deployment that has not
 * written `ranking.weights`, and handing the query back unchanged is what makes
 * that state *exactly* the search this platform ran before `SRCH-4`.
 */
export function applyRanking(
  query: Record<string, unknown>,
  plan: SearchRankingPlan | null,
  hasText: boolean,
): Record<string, unknown> {
  if (plan === null) return query;

  const functions = buildRankingFunctions(plan);
  // Only the base matched: every weighted term was either zero or unanswerable
  // for this request (no point, no affinity). A wrapper that multiplies every
  // score by exactly 1 is six evaluations per document for no ordering change.
  if (functions.length <= 1) return query;

  return {
    function_score: {
      query,
      functions,
      score_mode: 'sum',
      // See (4). With no words there is no relevance to modulate, and
      // multiplying a filter-only query's zero would order the page by id.
      boost_mode: hasText ? 'multiply' : 'sum',
    },
  };
}

/**
 * The six terms, as `function_score` functions.
 *
 * A term is **absent** rather than present-and-zero whenever it is weighted
 * zero or cannot be answered for this request. Absent costs nothing to
 * evaluate, and it is the difference between "the administrator turned
 * proximity off" and "this caller gave us no point" being indistinguishable in
 * the body a reviewer reads.
 *
 * Exported for the test: the body *is* the ranking, and a mistake in it is a
 * result order nobody can explain.
 */
export function buildRankingFunctions(plan: SearchRankingPlan): Record<string, unknown>[] {
  const { weights } = plan;
  const functions: Record<string, unknown>[] = [BASE_FUNCTION];

  if (weights.location > 0 && plan.point !== null) {
    functions.push({
      // See (1): without this guard, every document with no address scores 1.0.
      filter: { exists: { field: 'location' } },
      gauss: {
        location: {
          origin: { lat: plan.point.lat, lon: plan.point.lon },
          scale: `${String(plan.scales.locationScaleKm)}km`,
          decay: DECAY_AT_SCALE,
        },
      },
      weight: weights.location,
    });
  }

  const interest = interestFilter(plan.affinity);
  if (weights.interest > 0 && interest !== null) {
    functions.push({ filter: interest, weight: weights.interest });
  }

  if (weights.date > 0) {
    /*
     * Two functions sharing one weight, with complementary filters, because
     * "date" means two things to two kinds of row and a document is exactly one
     * of them. An event has a `startsAt` and the question is how soon it is; a
     * business, a product and a group do not, and the question is how recently
     * they appeared.
     *
     * The decay is symmetric about `now`, so an event that has already happened
     * scores like one equally far in the future. That is deliberate rather than
     * overlooked: whether past events belong in a result set is the caller's
     * `dateFrom`, and a *ranking* term that tried to answer it would be
     * silently excluding rows somebody asked for.
     */
    const origin = plan.now.toISOString();
    functions.push({
      filter: { exists: { field: 'startsAt' } },
      gauss: {
        startsAt: {
          origin,
          scale: `${String(plan.scales.upcomingScaleDays)}d`,
          decay: DECAY_AT_SCALE,
        },
      },
      weight: weights.date,
    });
    functions.push({
      filter: {
        bool: {
          must_not: [{ exists: { field: 'startsAt' } }],
          filter: [{ exists: { field: 'createdAt' } }],
        },
      },
      gauss: {
        createdAt: {
          origin,
          scale: `${String(plan.scales.recencyScaleDays)}d`,
          decay: DECAY_AT_SCALE,
        },
      },
      weight: weights.date,
    });
  }

  if (weights.popularity > 0) {
    /*
     * Two fields, one weight, and no guard — see (3): `missing: 0` makes a
     * document without the field score zero, which a decay function would not.
     * A document carries at most one of these, so the pair behaves as one term
     * that asks "how many people are behind this row" in whichever vocabulary
     * the row has.
     */
    const factor = referenceFactor(plan.scales.popularityReference);
    for (const field of ['reviewCount', 'memberCount']) {
      functions.push({
        field_value_factor: { field, modifier: 'log1p', missing: 0, factor },
        weight: weights.popularity,
      });
    }
  }

  if (weights.quality > 0) {
    functions.push({
      field_value_factor: {
        field: 'rating',
        missing: 0,
        // `review.rating_scale_max`, so a five-star deployment and a ten-star
        // one weigh quality identically. Never a literal here.
        factor: plan.ratingScaleMax > 0 ? 1 / plan.ratingScaleMax : 0,
      },
      weight: weights.quality,
    });
  }

  if (weights.sponsorship > 0) {
    /*
     * `masonry.featured.buy`, the same paid placement `HOME-1` orders by — and
     * deliberately **not** `SRCH-5`'s editorial slots, which are *pinned* to the
     * first page by `SearchService` and carry `sponsored: true`. Weighting a
     * pinned result would be paying twice for one placement and would put an
     * advertisement on every page of a scroll.
     */
    functions.push({ filter: { term: { featured: true } }, weight: weights.sponsorship });
  }

  return functions;
}

/**
 * "Does this result carry something the viewer has shown affinity for?"
 *
 * One clause over both vocabularies rather than two terms, because it is one
 * question: a group matching on a topic and a café matching on a category are
 * the same statement about the same reader. `null` when there is nothing to
 * match, which drops the term rather than adding a clause that matches nothing.
 */
function interestFilter(affinity: ViewerAffinity): Record<string, unknown> | null {
  const should: Record<string, unknown>[] = [];
  if (affinity.categoryIds.length > 0) {
    should.push({ terms: { categoryIds: [...affinity.categoryIds] } });
  }
  if (affinity.topicIds.length > 0) should.push({ terms: { topicIds: [...affinity.topicIds] } });
  if (should.length === 0) return null;
  return { bool: { should, minimum_should_match: 1 } };
}

/**
 * `1 / log1p(reference)` — what turns a raw count into a term that reaches 1 at
 * the administrator's reference.
 *
 * Guarded against a reference of zero even though the schema refuses one,
 * because the alternative is `Infinity` reaching the cluster as a `factor` and
 * a 400 on every search rather than a bad ordering.
 */
function referenceFactor(reference: number): number {
  const divisor = Math.log1p(reference);
  return divisor > 0 ? 1 / divisor : 0;
}

/**
 * A digest of everything that decides the ranking, for the cursor's
 * fingerprint.
 *
 * `fingerprintOf` already carries the query and the mode, because a cursor
 * minted under one ordering is not a position in another (P83b). The ranking is
 * the third thing that moves results around, and all three of its inputs move
 * independently of the query: an administrator edits a weight or a scale, and a
 * *reader* changes their own affinity by joining a group. Without this, a
 * cursor from before any of those would resume a new ordering at an old
 * position — which reads as results randomly missing, the exact failure the
 * fingerprint exists to catch.
 *
 * `''` when there is no ranking, so a deployment that has set no weights mints
 * exactly the fingerprints it minted before P83c and every open cursor survives
 * the deploy.
 */
export function rankingSignatureOf(
  weights: SearchRankingWeights | null,
  scales: SearchRankingScales,
  ratingScaleMax: number,
  affinitySignature: string,
): string {
  if (weights === null) return '';
  const parts = JSON.stringify([weights, scales, ratingScaleMax, affinitySignature]);
  return createHash('sha256').update(parts, 'utf8').digest('base64url').slice(0, 16);
}
