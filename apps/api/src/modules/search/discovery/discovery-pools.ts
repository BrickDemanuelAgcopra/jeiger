/**
 * `SRCH-4`'s discovery shelves, as OpenSearch bodies (feature map §5 row 6;
 * PDD §11; ADR-094).
 *
 * Pure functions, for `query-builder.ts`' and `ranking-functions.ts`' reason:
 * the whole of "what does this shelf select, and what orders it" is then
 * testable without a cluster, a container or a Nest graph, and the test can
 * read the body it asserts against. Everything needing I/O — the config rows,
 * the viewer's affinity, the resolved point — arrives in {@link DiscoveryPlan},
 * which `DiscoveryService` assembles.
 *
 * ## A shelf is a pool and an order, and they are different things
 *
 * The pool is a **filter** — "created inside the recency scale", "within the
 * location scale of the caller", "at least the popularity reference reviews or
 * members" — and it is what the shelf's name promises. The order is
 * `recommendation.weights`, applied inside the pool.
 *
 * Keeping them apart is what stops an administrator accidentally renaming a
 * shelf: turn `popularity` up and Hot & New is still only new things, because
 * Hot & New is not a sort. The alternative considered — each shelf pinning its
 * own term at weight one, with the administrator's weights added on top — reads
 * better on an untouched deployment and loses that guarantee the moment
 * anybody tunes anything. ADR-094 §2.
 *
 * ## With no weights, the order is a seeded daily shuffle
 *
 * A wordless, filter-only query scores every hit exactly `0.0` — the fourth of
 * ADR-093's five cluster facts — so "no weights" cannot mean "no ordering
 * clause": it would mean a page ordered by document id, which is neither a
 * selection nor a shuffle and looks like neither.
 *
 * So when nothing is weighted, `_score` is a `random_score` seeded by
 * `discoverySeedOf(shelf, region, day)` over the document id. That is `HOME-1`'s
 * shipped "ordered featured → random across businesses" generalised: the shelf
 * is a stable daily selection from its pool, which is exactly what its name
 * claims and nothing more. Confirmed with the user before implementation.
 *
 * `random_score` rather than `shuffleRank` in `@jeiger/contracts`, and the
 * difference from the masonry is where the pool is: the masonry ranks rows it
 * read out of Postgres, so its shuffle has to be arithmetic this process can
 * apply, while a shelf never leaves the cluster. What crosses the wire is the
 * **seed**, which is why `discoverySeedOf` is in contracts and this file is not.
 *
 * ## The pools are measured against `ranking.scales`
 *
 * And not against a second set of numbers. "How far is nearby", "how long is
 * new" and "how many is popular" each have one answer per market, and
 * `ranking.scales` already states all three — with those words, in that file.
 * Two keys would be two answers to one question, which is the argument that
 * already made `locationScaleKm` equal `feed.proximity_radius_km`.
 */

import {
  DISCOVERY_SHELF_TYPES,
  discoverySeedOf,
  type DiscoveryShelfKey,
  type SearchEntityType,
  type SearchRankingScales,
} from '@jeiger/contracts';

import {
  applyRanking,
  type RankingPoint,
  type SearchRankingPlan,
} from '../ranking/ranking-functions.js';

/** Everything a shelf needs. Assembled by `DiscoveryService`. */
export interface DiscoveryPlan {
  /**
   * The administrator's ordering, or `null` where nothing is weighted.
   *
   * The same {@link SearchRankingPlan} the search path builds, carrying
   * `recommendation.weights` in place of `ranking.weights` — one plan type
   * because it is one set of six terms (`RecommendationWeightsSchema` *is*
   * `SearchRankingWeightsSchema`), and a second identical interface would be
   * the copy that eventually disagrees.
   */
  readonly ranking: SearchRankingPlan | null;
  /** `ranking.scales` — what counts as near, new and popular in this market. */
  readonly scales: SearchRankingScales;
  /** Where the caller is. `null` is what makes `near_you` unavailable. */
  readonly point: RankingPoint | null;
  /** Alpha-2, or `global`. Part of the shuffle seed, never a filter. */
  readonly region: string;
  /** `YYYY-MM-DD`, UTC. The other part of the seed. */
  readonly seedDay: string;
  /** The instant the pools are measured from. Passed in, never `Date.now()`. */
  readonly now: Date;
  readonly limit: number;
  /**
   * The types this deployment actually serves — the public four after
   * `search.index_rules`, resolved once by `DiscoveryService`.
   *
   * A shelf intersects its own catalogue with this rather than trusting the
   * index selection alone, for the reason `SearchService` does the same: an
   * administrator turning a type off means "stop returning it", and an index
   * that still exists with documents in it would keep answering. `people` is
   * never in here whatever the rule says — `PUBLIC_SEARCH_TYPES` is a code
   * boundary, not a setting (ADR-073).
   */
  readonly enabledTypes: readonly SearchEntityType[];
}

/**
 * The indexes one shelf reads: its own catalogue, narrowed to what this
 * deployment serves.
 *
 * Empty is a possible answer — `suggested_groups` on a deployment with `group`
 * turned off — and it is what makes the shelf come back empty rather than
 * searching every index.
 */
export function indexesFor(
  shelf: DiscoveryShelfKey,
  plan: DiscoveryPlan,
): readonly SearchEntityType[] {
  return DISCOVERY_SHELF_TYPES[shelf].filter((type) => plan.enabledTypes.includes(type));
}

/**
 * Whether this request can draw this shelf at all.
 *
 * Two ways it cannot, and they are different failures. `near_you` without a
 * point is a question nobody asked, and drawing it unfiltered would silently
 * answer a different one — that one is reported to the reader
 * (`location_required`). A shelf whose every type is turned off is an
 * administrator's decision and reports nothing: an empty shelf is the whole
 * truth.
 */
export function shelfIsDrawable(shelf: DiscoveryShelfKey, plan: DiscoveryPlan): boolean {
  if (indexesFor(shelf, plan).length === 0) return false;
  return shelf !== 'near_you' || plan.point !== null;
}

/** Whether the reader should be told *why* a shelf is missing. */
export function shelfNeedsLocation(shelf: DiscoveryShelfKey, plan: DiscoveryPlan): boolean {
  return shelf === 'near_you' && plan.point === null && indexesFor(shelf, plan).length > 0;
}

/**
 * The pool — the filter clauses that decide what is *in* a shelf.
 *
 * Exported for the test: the pool is the shelf, and a mistake here is a shelf
 * whose name is a lie.
 */
export function buildPoolFilters(
  shelf: DiscoveryShelfKey,
  plan: DiscoveryPlan,
): Record<string, unknown>[] {
  const filters: Record<string, unknown>[] = [
    // The one filter on every search, and on every shelf. Feature map §5's
    // "search visibility toggles": a private group says `false`, and this
    // module never learns what "private" means.
    { term: { searchable: true } },
    // Belt and braces beside the index selection, and the belt is the one that
    // matters: a type an administrator turned off must stop being returned even
    // though its index still exists and still holds documents.
    { terms: { entityType: [...indexesFor(shelf, plan)] } },
  ];

  switch (shelf) {
    case 'recommended': {
      /*
       * The affinity is a *filter* here and a scoring term in `/search`, and
       * the difference is what the two surfaces are for. A search is a question
       * somebody asked and personalisation may only nudge its answer; a shelf
       * called Recommended with nothing personal in it is not a recommendation.
       *
       * A viewer with no affinity — a visitor, or somebody who has joined
       * nothing — gets no clause, so the pool is the whole directory and the
       * shelf is an ordinary daily selection. That is the honest answer: the
       * platform has nothing to recommend *on* yet, and an empty shelf would
       * hide the directory from exactly the people who have not seen it.
       */
      const interest = interestPool(plan.ranking);
      if (interest !== null) filters.push(interest);
      break;
    }

    case 'hot_and_new': {
      filters.push({
        range: {
          createdAt: { gte: daysBefore(plan.now, plan.scales.recencyScaleDays).toISOString() },
        },
      });
      break;
    }

    case 'popular': {
      /*
       * Either count clears the floor, because a business is popular by reviews
       * and a group by members and no document carries both. `should` with
       * `minimum_should_match: 1` rather than two shelves.
       *
       * On a deployment where `REV-1` has not filled `reviewCount` yet, this
       * pool is groups and nothing else — and an empty-ish Popular shelf is the
       * correct answer to "what is popular" before anybody has reviewed
       * anything. A floor low enough to always match would make the shelf a
       * synonym for the directory.
       */
      const reference = plan.scales.popularityReference;
      filters.push({
        bool: {
          should: [
            { range: { reviewCount: { gte: reference } } },
            { range: { memberCount: { gte: reference } } },
          ],
          minimum_should_match: 1,
        },
      });
      break;
    }

    case 'near_you': {
      // `shelfIsDrawable` refuses this shelf with no point; the guard is here
      // too because a body built without it would quietly be the whole index.
      if (plan.point === null) break;
      filters.push({
        geo_distance: {
          distance: `${String(plan.scales.locationScaleKm)}km`,
          location: { lat: plan.point.lat, lon: plan.point.lon },
        },
      });
      break;
    }

    case 'suggested_events': {
      /*
       * Ahead of now and inside the upcoming scale — the same window the `date`
       * ranking term decays over, so "soon" means one thing on both surfaces.
       * An event that has already started is not a suggestion, which is the one
       * place a shelf *does* take a position the ranking term deliberately does
       * not: `buildRankingFunctions` decays symmetrically about now because
       * excluding the past is the caller's `dateFrom`, and here there is no
       * caller to have asked.
       */
      filters.push({
        range: {
          startsAt: {
            gte: plan.now.toISOString(),
            lte: daysAfter(plan.now, plan.scales.upcomingScaleDays).toISOString(),
          },
        },
      });
      break;
    }

    case 'suggested_groups': {
      /*
       * **A group the viewer has already joined can appear here**, and it is
       * worth knowing why rather than discovering it on a screen: the affinity
       * that narrows this pool is *derived from* their memberships, so the
       * topics that make a group relevant are often the topics of a group they
       * are already in.
       *
       * Excluding them would mean knowing which groups those are, and
       * `ViewerAffinityRegistry` deliberately answers in taxonomy ids rather
       * than row ids — the whole reason it is a registry is that this module
       * may not read `group_members`. Fixing it properly is a second, narrower
       * question for the owning module ("which of these ids is this person
       * already in?"), not a widening of the affinity seam, which would hand
       * every future reader of it a membership list. Same shape for
       * `suggested_events` and an RSVP. PRD §12 q579.
       */
      const interest = interestPool(plan.ranking);
      if (interest !== null) filters.push(interest);
      break;
    }
  }

  return filters;
}

/**
 * One shelf's whole request body.
 *
 * `size` is the limit exactly, not one more: a shelf is a shelf and there is no
 * next page to report. `track_total_hits: false` for the same reason — nothing
 * renders a count, and asking the cluster to produce one is work no reader sees.
 *
 * The sort ends in the document id, as every sort in this module does, so the
 * order is total and two documents the score cannot separate still come back in
 * the same order on two replicas.
 */
export function buildShelfBody(
  shelf: DiscoveryShelfKey,
  plan: DiscoveryPlan,
): Record<string, unknown> {
  const pool = { bool: { filter: buildPoolFilters(shelf, plan) } };

  return {
    size: plan.limit,
    track_total_hits: false,
    query: orderPool(shelf, pool, plan),
    sort: [{ _score: { order: 'desc' } }, { id: { order: 'asc' } }],
  };
}

/**
 * The ordering clause — the administrator's weights, or the daily shuffle.
 *
 * `applyRanking` hands a query **back untouched** in two cases: no weights at
 * all, and weights whose every term is unanswerable for this request (a
 * `location` weight with no point, an `interest` weight with no affinity). Both
 * would leave a filter-only query scoring `0.0`, so the shuffle is chosen by
 * asking whether the wrapper was actually built rather than by re-deriving the
 * condition — one question, asked of the thing that answers it.
 */
function orderPool(
  shelf: DiscoveryShelfKey,
  pool: Record<string, unknown>,
  plan: DiscoveryPlan,
): Record<string, unknown> {
  const ranked = applyRanking(pool, plan.ranking, false);
  if (ranked !== pool) return ranked;

  return {
    function_score: {
      query: pool,
      random_score: { seed: discoverySeedOf(shelf, plan.region, plan.seedDay), field: 'id' },
      // The pool scores 0.0, so there is nothing to combine with: `replace`
      // says that plainly where `sum` would work by arithmetic accident.
      boost_mode: 'replace',
    },
  };
}

/**
 * "Carries something this viewer has shown affinity for", as a filter.
 *
 * Deliberately the same clause `buildRankingFunctions` scores with — one
 * `bool.should` over both taxonomy vocabularies — because it is one question
 * about one reader, and two spellings of it would let a shelf and a search
 * disagree about what somebody is interested in.
 *
 * `null` when the plan has no affinity to match, including when there is no
 * ranking plan at all: an unweighted deployment still draws Recommended, from
 * the whole directory.
 */
function interestPool(ranking: SearchRankingPlan | null): Record<string, unknown> | null {
  if (ranking === null) return null;

  const should: Record<string, unknown>[] = [];
  if (ranking.affinity.categoryIds.length > 0) {
    should.push({ terms: { categoryIds: [...ranking.affinity.categoryIds] } });
  }
  if (ranking.affinity.topicIds.length > 0) {
    should.push({ terms: { topicIds: [...ranking.affinity.topicIds] } });
  }
  if (should.length === 0) return null;

  return { bool: { should, minimum_should_match: 1 } };
}

const MS_PER_DAY = 86_400_000;

function daysBefore(now: Date, days: number): Date {
  return new Date(now.getTime() - days * MS_PER_DAY);
}

function daysAfter(now: Date, days: number): Date {
  return new Date(now.getTime() + days * MS_PER_DAY);
}
