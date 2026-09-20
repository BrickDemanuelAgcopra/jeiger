/**
 * `SearchQuery` → an OpenSearch request body (`SRCH-1`, `SRCH-3`).
 *
 * Pure functions rather than a service, for the reason the hours engine is pure:
 * the whole of "what does this filter combination mean" is then testable
 * without a cluster, a container or a Nest graph, and the tests can read the
 * body they assert against.
 *
 * Everything the builder needs that is not in the query itself — the resolved
 * geo point, the attribute catalogue, the typo policy, the time-of-day bands —
 * arrives in `QueryBuildContext`. Resolving those is `SearchService`'s job,
 * because each one is a `ConfigStore` or a cross-module read, and none of them
 * belongs in a function whose value is that it does no I/O.
 *
 * ## Everything narrowing is a `filter`, and only the text is a `must`
 *
 * A clause in `filter` is not scored and is cached by OpenSearch; a clause in
 * `must` contributes to `_score`. Every one of `SRCH-3`'s filters is a yes/no
 * question — a business either is open now or is not — so putting them in
 * `filter` is both faster and more honest: a listing does not become *more
 * relevant* by having Wi-Fi.
 *
 * ## Typo tolerance is a second `should`, not a looser first one
 *
 * The text query is two clauses: an exact `multi_match` and, when
 * `search.typo_tolerance` allows it, a fuzzy one. Two clauses rather than one
 * fuzzy clause because a document matching *both* scores higher than one
 * matching only the fuzzy clause — so an exact hit outranks a near-miss without
 * a boost having to be invented to say so. `minimum_should_match: 1` is what
 * makes the pair a single "matches the text" requirement.
 *
 * ## Every sort ends in the id
 *
 * `search_after` needs a *total* order: two documents with the same score, the
 * same rating or the same price would otherwise be paginated in whatever order
 * the shard happened to return, and a document could appear on two pages or on
 * none. The id tiebreaker is what makes the cursor exact, and it is why
 * `SearchResponse` can promise an infinite scroll that does not repeat itself.
 *
 * ## `SRCH-4`'s ranking wraps the query and never changes which documents match
 *
 * The administrator's weights arrive as `context.ranking` and are applied by
 * `applyRanking` (`../ranking/ranking-functions.ts`, where the five cluster
 * facts behind that shape are written down). It is a wrapper rather than a
 * clause on purpose: a `function_score` changes `_score` and nothing else, so
 * every filter in this file still decides the result *set* exactly as it did,
 * `_score` is still a sort like any other, and the `search_after` cursor above
 * keeps working because the sort still ends in the id.
 *
 * A `null` plan — every deployment until somebody writes `ranking.weights` —
 * produces the identical body this file produced before P83c.
 */

import {
  attributeFieldPath,
  hybridNormalizationWeights,
  timeOfDayRanges,
  type AttributeFilterMapping,
  type SearchHybrid,
  type SearchQuery,
  type TimeOfDayBands,
  type TypoTolerance,
} from '@jeiger/contracts';

import { applyRanking, type SearchRankingPlan } from '../ranking/ranking-functions.js';
import {
  HIGHLIGHT_FIELDS,
  HIGHLIGHT_FRAGMENT_COUNT,
  HIGHLIGHT_FRAGMENT_SIZE,
  TEXT_SEARCH_FIELDS,
} from '../search.constants.js';

/** A point on the earth, in the shape OpenSearch takes it. */
export interface GeoPoint {
  readonly lat: number;
  readonly lon: number;
}

/** What the builder needs beyond the query. Resolved by `SearchService`. */
export interface QueryBuildContext {
  /** Where `near` put us, or the centroid of `locationId`. Null for neither. */
  readonly point: GeoPoint | null;
  /** Only set when the caller asked for a radius; a `locationId` is not a radius. */
  readonly radiusKm: number | null;
  /** The catalogued attributes, by `filterMapping.field`. */
  readonly attributes: ReadonlyMap<string, AttributeFilterMapping>;
  readonly typo: TypoTolerance;
  readonly bands: TimeOfDayBands;
  /**
   * `SRCH-4`'s weights, or `null` for a deployment that has set none.
   *
   * `null` is the shipped state and means the bodies below are byte for byte
   * what they were before P83c — which is why `applyRanking` hands the query
   * back rather than wrapping it in a `function_score` whose every function is
   * weighted zero.
   */
  readonly ranking: SearchRankingPlan | null;
  readonly limit: number;
  /** OpenSearch's own sort values from the previous page, or null for the first. */
  readonly searchAfter: readonly unknown[] | null;
  readonly now: Date;
}

/** A filter naming an attribute the taxonomy does not have — a 400, not a no-op. */
export class UnknownAttributeFilterError extends Error {
  constructor(readonly field: string) {
    super(`No filterable attribute is catalogued as "${field}".`);
    this.name = 'UnknownAttributeFilterError';
  }
}

/** A filter whose value does not match the attribute's catalogued kind — also a 400. */
export class AttributeFilterShapeError extends Error {
  constructor(
    readonly field: string,
    readonly kind: string,
  ) {
    super(`The "${field}" filter takes a ${describeKind(kind)}.`);
    this.name = 'AttributeFilterShapeError';
  }
}

function describeKind(kind: string): string {
  if (kind === 'boolean') return 'true or false';
  if (kind === 'terms') return 'list of option keys';
  return 'range with a min, a max, or both';
}

/**
 * The whole request body.
 *
 * `size` is one more than the page, which is how `hasMore` is answered without
 * trusting `total`: OpenSearch stops counting exactly at ten thousand by
 * default, so a `total` of 10 000 cannot tell you whether there is another page.
 * The extra hit can.
 */
export function buildSearchBody(
  query: SearchQuery,
  context: QueryBuildContext,
): Record<string, unknown> {
  const filters = buildFilters(query, context);
  const text = buildTextClauses(query, context.typo);

  return {
    size: context.limit + 1,
    // Exact up to a bound: the count is `SearchResponse.total`, which is
    // documented as approximate above it and is never used to decide paging.
    track_total_hits: 10_000,
    query: applyRanking(
      {
        bool: {
          filter: filters,
          ...(text.length === 0 ? {} : { should: text, minimum_should_match: 1 }),
        },
      },
      context.ranking,
      query.q !== undefined,
    ),
    sort: buildSort(query, context),
    ...(query.q === undefined ? {} : { highlight: buildHighlight() }),
    ...(context.searchAfter === null ? {} : { search_after: [...context.searchAfter] }),
  };
}

/**
 * `SRCH-2`'s hybrid body: the same filters, scored two ways and blended.
 *
 * ## It is a different query shape, not a clause added to the one above
 *
 * The obvious implementation — a `knn` clause in the `bool.should` beside the
 * text clauses, with the administrator's weights as `boost` values — runs, and
 * it is wrong in a way nothing reports. BM25 scores are unbounded and a
 * `knn_vector` score is bounded in a small interval, so a "blend" of the two
 * raw numbers is not a blend: the keyword half wins every time and the weights
 * mostly do nothing. OpenSearch's `hybrid` query with a `normalization-
 * processor` exists precisely for this, and its weights array **is** PDD §11's
 * "admin-tunable blend".
 *
 * ## The pipeline is not optional, and its absence is not a degradation
 *
 * Verified on the cluster: a `hybrid` query with **no** normalization pipeline
 * returns the sub-queries' hits *concatenated*, with sentinel scores in the
 * billions and **the same document twice**. So the pipeline travels with the
 * query as an inline `search_pipeline` rather than being a stored pipeline
 * somebody could delete, and nothing here ever sends `hybrid` without it.
 *
 * Verified with it: a hybrid query with **one** sub-query and `min_max` scores
 * every hit `1.0`, because the minimum and the maximum of one list are the same
 * number. `hybridUsesVector` is what keeps that case out — a search with no
 * vector runs `buildSearchBody` instead.
 *
 * ## Its cursor is an offset, and that is forced
 *
 * `hybrid` refuses `_score` combined with any other sort criterion, and
 * `_score` alone is not a total order — so the `search_after` cursor every
 * other search uses is impossible here. It takes `from`/`size` with a declared
 * `pagination_depth`, so `SearchService` mints an offset cursor for this mode
 * and the hybrid scroll ends where the depth does. That is a real limit rather
 * than a bug, and it is why `search.hybrid.paginationDepth` is a setting.
 */
export function buildHybridBody(
  query: SearchQuery,
  context: QueryBuildContext,
  hybrid: SearchHybrid,
  vector: readonly number[],
  offset: number,
): Record<string, unknown> {
  const filters = buildFilters(query, context);
  const text = buildTextClauses(query, context.typo);

  return {
    size: context.limit + 1,
    from: offset,
    track_total_hits: 10_000,
    query: {
      hybrid: {
        pagination_depth: hybrid.paginationDepth,
        /*
         * Keyword first, then semantic — the order `hybridNormalizationWeights`
         * produces. The processor matches weights to sub-queries *positionally*
         * and nothing in the request says which is which, so a swap here is not
         * an error: it is the administrator's setting applied backwards.
         */
        queries: [
          /*
           * `SRCH-4`'s ranking rides on **each sub-query**, not on the whole.
           * OpenSearch refuses a `hybrid` wrapped in a `function_score` — "must
           * be a top level query" — and the alternative its error message
           * suggests, a `bool` with `should` clauses, is the shape ADR-092 §1
           * rejected. Both halves carry it rather than only the keyword one, so
           * a document the vector half alone retrieves is ranked too.
           */
          applyRanking(
            { bool: { filter: filters, should: text, minimum_should_match: 1 } },
            context.ranking,
            query.q !== undefined,
          ),
          applyRanking(
            {
              knn: {
                embedding: {
                  vector: [...vector],
                  k: hybrid.knnK,
                  /*
                   * The filters again, inside the kNN clause. A `knn` query
                   * applies its own `filter` *during* the graph traversal, so
                   * without this the vector half would spend its whole `k` on
                   * documents the search already excludes — a search of one city
                   * whose semantic results are all in another, then discarded.
                   */
                  filter: { bool: { filter: filters } },
                },
              },
            },
            context.ranking,
            // A kNN score is a similarity, never zero for a retrieved document,
            // so the ranking multiplies here whatever the caller typed — the
            // `boost_mode` branch exists for a filter-only `bool`, which this
            // is not.
            true,
          ),
        ],
      },
    },
    // No `sort`: `hybrid` refuses `_score` beside anything else, and the
    // processor's combined score is the ordering. See the header.
    ...(query.q === undefined ? {} : { highlight: buildHighlight() }),
    search_pipeline: {
      phase_results_processors: [
        {
          'normalization-processor': {
            normalization: { technique: hybrid.normalization },
            combination: {
              technique: hybrid.combination,
              parameters: { weights: hybridNormalizationWeights(hybrid) },
            },
          },
        },
      ],
    },
  };
}

/** The exact clause, and the fuzzy one when the policy allows it. */
export function buildTextClauses(
  query: SearchQuery,
  typo: TypoTolerance,
): Record<string, unknown>[] {
  if (query.q === undefined) return [];

  const clauses: Record<string, unknown>[] = [
    { multi_match: { query: query.q, fields: [...TEXT_SEARCH_FIELDS], type: 'best_fields' } },
  ];

  if (typo.enabled && longestTermLength(query.q) >= typo.minTermLength) {
    clauses.push({
      multi_match: {
        query: query.q,
        fields: [...TEXT_SEARCH_FIELDS],
        type: 'best_fields',
        fuzziness: typo.fuzziness,
        prefix_length: typo.prefixLength,
        max_expansions: typo.maxExpansions,
        // Synonym expansion and fuzziness together multiply the terms a query
        // produces; `and` on the fuzzy clause keeps a two-word search from
        // matching a document that only fuzzily contains one of them.
        operator: 'and',
      },
    });
  }

  return clauses;
}

/**
 * Whether the query is long enough to be worth fuzzing.
 *
 * The longest term rather than every term, because a real search is a mix —
 * "the barr" should still find "the bar" — and `AUTO` scales edits per term, so
 * the short words in that query are matched exactly anyway. With a *fixed*
 * fuzziness this gate is the only thing stopping two edits being applied to a
 * three-letter word, where they match almost anything.
 */
function longestTermLength(text: string): number {
  return text
    .split(/\s+/u)
    .reduce((longest, term) => (term.length > longest ? term.length : longest), 0);
}

/** Every narrowing clause, in the order they are cheapest to evaluate. */
export function buildFilters(
  query: SearchQuery,
  context: QueryBuildContext,
): Record<string, unknown>[] {
  const filters: Record<string, unknown>[] = [
    // The one filter on every search. Feature map §5's "search visibility
    // toggles": a private group is a document that says `false`, and this
    // module never learns what "private" means.
    { term: { searchable: true } },
  ];

  if (query.categoryIds !== undefined) {
    filters.push({ terms: { categoryIds: [...query.categoryIds] } });
  }
  if (query.topicIds !== undefined) {
    filters.push({ terms: { topicIds: [...query.topicIds] } });
  }

  /*
   * A place and a radius are different filters, deliberately.
   *
   * `near` is "within N km of me" and is a `geo_distance`. `locationId` is "in
   * London", which is an administrative fact — matched against the document's
   * `locationPath`, so a search of a country finds a business pinned to a city
   * inside it. Turning the second into a radius around a centroid would give a
   * different, worse answer: a circle over a city clips its edges and spills
   * into the next one.
   */
  if (query.near !== undefined && context.point !== null && context.radiusKm !== null) {
    filters.push({
      geo_distance: { distance: `${context.radiusKm}km`, location: context.point },
    });
  }
  if (query.locationId !== undefined) {
    filters.push({ term: { locationPath: query.locationId } });
  }
  if (query.bounds !== undefined) {
    filters.push({
      geo_bounding_box: {
        location: {
          top_left: { lat: query.bounds.north, lon: query.bounds.west },
          bottom_right: { lat: query.bounds.south, lon: query.bounds.east },
        },
      },
    });
  }

  /*
   * "Open now", as a `term` on a `date_range` field.
   *
   * The document carries the concrete UTC intervals its schedule expands to,
   * so this is exact rather than a boolean somebody refreshed an hour ago —
   * and it needs no per-document time-zone arithmetic, which is the thing a
   * query cannot do. A closure produces no window at all (`openingWindows`
   * drops a closed date), so a closed business simply fails to match.
   *
   * A document with no opening hours — every product, group and event — has no
   * windows and is therefore excluded. That is right: "open now" is a question
   * about a place, and a caller who asks it of a product search is asking for
   * nothing.
   */
  if (query.openNow === true) {
    filters.push({ term: { openWindows: { value: context.now.toISOString() } } });
  }

  if (query.priceLevels !== undefined) {
    filters.push({ terms: { priceLevel: [...query.priceLevels] } });
  }
  if (query.minRating !== undefined) {
    filters.push({ range: { rating: { gte: query.minRating } } });
  }
  if (query.venueCapable !== undefined) {
    filters.push({ term: { venueCapable: query.venueCapable } });
  }
  if (query.badges !== undefined) {
    filters.push({ terms: { badges: [...query.badges] } });
  }
  if (query.hasMedia === true) {
    // An empty array indexes as no value at all, so `exists` is exactly "has at
    // least one image" with no count to maintain.
    filters.push({ exists: { field: 'imageIds' } });
  }
  if (query.hasMedia === false) {
    filters.push({ bool: { must_not: [{ exists: { field: 'imageIds' } }] } });
  }

  if (query.dateFrom !== undefined || query.dateTo !== undefined) {
    filters.push({
      range: {
        startsAt: {
          ...(query.dateFrom === undefined ? {} : { gte: query.dateFrom }),
          ...(query.dateTo === undefined ? {} : { lte: query.dateTo }),
        },
      },
    });
  }
  if (query.formats !== undefined) {
    filters.push({ terms: { format: [...query.formats] } });
  }
  if (query.timesOfDay !== undefined) {
    filters.push(buildTimeOfDayFilter(query.timesOfDay, context.bands));
  }

  for (const [field, value] of Object.entries(query.attributes ?? {})) {
    filters.push(buildAttributeFilter(field, value, context.attributes));
  }

  return filters;
}

/**
 * The time-of-day bands, as ranges over minutes from *local* midnight.
 *
 * On `startsAtLocalMinutes` rather than on `startsAt`, for the reason
 * `openWindows` exists: "an evening event" means evening where the event is,
 * and a UTC instant cannot be compared against a wall-clock band without the
 * document's own zone. Several bands are OR-ed, and the night band contributes
 * two ranges because it wraps past midnight.
 */
function buildTimeOfDayFilter(
  bands: readonly string[],
  configured: TimeOfDayBands,
): Record<string, unknown> {
  const ranges = bands.flatMap((band) =>
    timeOfDayRanges(configured, band as keyof TimeOfDayBands).map(([start, end]) => ({
      range: { startsAtLocalMinutes: { gte: start, lt: end } },
    })),
  );

  // Every named band retired to an empty range is a filter that matches
  // nothing, which is what the caller asked for — not one that matches
  // everything, which is what an empty `should` would do.
  return { bool: { should: ranges, minimum_should_match: 1 } };
}

/**
 * One taxonomy-driven filter.
 *
 * The attribute's **catalogued kind** decides how the value is read, never the
 * value's own shape. A `true` sent for a `terms` attribute is a client
 * confusing two filters, and guessing from the JSON type would turn that into a
 * query that runs and answers the wrong question.
 */
export function buildAttributeFilter(
  field: string,
  value: unknown,
  catalogue: ReadonlyMap<string, AttributeFilterMapping>,
): Record<string, unknown> {
  const mapping = catalogue.get(field);
  if (mapping === undefined) throw new UnknownAttributeFilterError(field);

  const path = attributeFieldPath(mapping);

  if (mapping.kind === 'boolean') {
    if (typeof value !== 'boolean') throw new AttributeFilterShapeError(field, mapping.kind);
    return { term: { [path]: value } };
  }

  if (mapping.kind === 'terms') {
    if (!Array.isArray(value) || value.some((entry) => typeof entry !== 'string')) {
      throw new AttributeFilterShapeError(field, mapping.kind);
    }
    return { terms: { [path]: value } };
  }

  if (typeof value !== 'object' || value === null || Array.isArray(value)) {
    throw new AttributeFilterShapeError(field, mapping.kind);
  }
  const { min, max } = value as { min?: unknown; max?: unknown };
  if (
    (min !== undefined && typeof min !== 'number') ||
    (max !== undefined && typeof max !== 'number') ||
    (min === undefined && max === undefined)
  ) {
    throw new AttributeFilterShapeError(field, mapping.kind);
  }
  return {
    range: {
      [path]: {
        ...(min === undefined ? {} : { gte: min }),
        ...(max === undefined ? {} : { lte: max }),
      },
    },
  };
}

/**
 * The sort, always ending in the id.
 *
 * `missing: '_last'` on every optional field, so a business with no rating
 * sorts below every rated one rather than above them — which is what `_first`,
 * OpenSearch's default for a descending sort, would do.
 */
export function buildSort(query: SearchQuery, context: QueryBuildContext): unknown[] {
  const tiebreak = { id: { order: 'asc' } };

  switch (query.sort ?? 'relevance') {
    case 'distance': {
      /* c8 ignore next -- the schema refuses a distance sort with no point. */
      if (context.point === null) return [tiebreak];
      return [{ _geo_distance: { location: context.point, order: 'asc', unit: 'km' } }, tiebreak];
    }
    case 'rating':
      return [{ rating: { order: 'desc', missing: '_last' } }, tiebreak];
    case 'newest':
      return [{ createdAt: { order: 'desc' } }, tiebreak];
    case 'price_asc':
      return [{ priceMinor: { order: 'asc', missing: '_last' } }, tiebreak];
    case 'price_desc':
      return [{ priceMinor: { order: 'desc', missing: '_last' } }, tiebreak];
    default:
      return [{ _score: { order: 'desc' } }, tiebreak];
  }
}

/** `BIZ-6`'s snippet: the fragments of the text that actually matched. */
function buildHighlight(): Record<string, unknown> {
  return {
    number_of_fragments: HIGHLIGHT_FRAGMENT_COUNT,
    fragment_size: HIGHLIGHT_FRAGMENT_SIZE,
    // Plain markers rather than `<em>`: the fragment is data on its way to
    // three different clients, one of which is React Native and none of which
    // should be handed markup to interpolate.
    pre_tags: ['['],
    post_tags: [']'],
    fields: Object.fromEntries(HIGHLIGHT_FIELDS.map((field) => [field, {}])),
  };
}
