/**
 * `SearchQuery` → an OpenSearch body (`SRCH-1`, `SRCH-3`).
 *
 * The builder is pure, so this is where the *meaning* of every filter is
 * pinned — with no cluster, no container and no Nest graph. What each block is
 * about:
 *
 * - **Filter versus must.** Every narrowing clause belongs in `filter`, which
 *   is unscored and cached. A listing does not become more relevant by having
 *   Wi-Fi, and a filter that crept into `must` would quietly reorder results.
 * - **`searchable`.** The one clause on every search. Feature map §5's "search
 *   visibility toggles" are a document field, and a query that could omit it
 *   would return a private group.
 * - **Open now.** A `term` on a `date_range`, which is the substitution the
 *   whole indexing design exists for.
 * - **Typo tolerance.** Two clauses rather than one loose one, so an exact hit
 *   outranks a near-miss without a boost having to say so.
 * - **Attribute filters.** Read by the attribute's *catalogued kind*, never by
 *   the value's JSON type — a mismatch is a 400, not a query that runs and
 *   answers a different question.
 * - **Sort.** Every sort ends in the id. Without a total order `search_after`
 *   can show a document twice or never, which is the one bug an infinite scroll
 *   must not have.
 */

import { describe, expect, it } from 'vitest';
import type {
  AttributeFilterMapping,
  SearchQuery,
  TimeOfDayBands,
  TypoTolerance,
} from '@jeiger/contracts';

import {
  AttributeFilterShapeError,
  buildFilters,
  buildSearchBody,
  buildSort,
  buildTextClauses,
  UnknownAttributeFilterError,
  type QueryBuildContext,
} from '../../../src/modules/search/query/query-builder.js';

const NOW = new Date('2026-09-10T12:00:00.000Z');

const BANDS: TimeOfDayBands = {
  morning: [300, 720],
  afternoon: [720, 1020],
  evening: [1020, 1260],
  night: [1260, 300],
};

const TYPO: TypoTolerance = {
  enabled: true,
  minTermLength: 4,
  fuzziness: 'AUTO',
  prefixLength: 1,
  maxExpansions: 50,
};

const mapping = (over: Partial<AttributeFilterMapping> = {}): AttributeFilterMapping => ({
  field: 'wifi',
  kind: 'boolean',
  control: 'toggle',
  position: 0,
  ...over,
});

function context(over: Partial<QueryBuildContext> = {}): QueryBuildContext {
  return {
    point: null,
    radiusKm: null,
    attributes: new Map(),
    typo: TYPO,
    bands: BANDS,
    ranking: null,
    limit: 20,
    searchAfter: null,
    now: NOW,
    ...over,
  };
}

/** The clauses, as JSON, so an assertion can look for one by shape. */
const filterJson = (query: SearchQuery, over: Partial<QueryBuildContext> = {}): string =>
  JSON.stringify(buildFilters(query, context(over)));

describe('the always-on clause', () => {
  it('filters on searchable, whatever else the query says', () => {
    // Feature map §5's visibility toggle is a document field, and this module
    // never learns what "private" means — it just refuses anything that says
    // `false`.
    expect(buildFilters({}, context())[0]).toEqual({ term: { searchable: true } });
  });

  it('puts every narrowing clause in `filter` and only the text in `should`', () => {
    const body = buildSearchBody({ q: 'coffee', openNow: true }, context()) as {
      query: { bool: { filter: unknown[]; should?: unknown[]; minimum_should_match?: number } };
    };

    expect(body.query.bool.filter.length).toBeGreaterThan(1);
    expect(body.query.bool.should).toHaveLength(2);
    expect(body.query.bool.minimum_should_match).toBe(1);
  });

  it('asks for one more hit than the page, to answer `hasMore` without trusting `total`', () => {
    // `track_total_hits` stops counting at ten thousand, so a `total` of 10 000
    // cannot say whether there is another page. The extra hit can.
    const body = buildSearchBody({}, context({ limit: 20 })) as { size: number };
    expect(body.size).toBe(21);
  });

  it('resumes from a cursor when there is one, and omits the key when there is not', () => {
    const first = buildSearchBody({}, context());
    expect(first).not.toHaveProperty('search_after');

    const next = buildSearchBody({}, context({ searchAfter: [1.5, 'abc'] })) as {
      search_after: unknown[];
    };
    expect(next.search_after).toEqual([1.5, 'abc']);
  });

  it('highlights only when there is text to highlight', () => {
    expect(buildSearchBody({ openNow: true }, context())).not.toHaveProperty('highlight');
    expect(buildSearchBody({ q: 'tea' }, context())).toHaveProperty('highlight');
  });
});

describe('text and typo tolerance', () => {
  it('is empty for a filter-only browse', () => {
    expect(buildTextClauses({ openNow: true }, TYPO)).toEqual([]);
  });

  it('adds a fuzzy clause beside the exact one, not instead of it', () => {
    // A document matching both scores above one matching only the fuzzy clause,
    // so an exact hit outranks a near-miss with no boost having to say so.
    const clauses = buildTextClauses({ q: 'coffee' }, TYPO);

    expect(clauses).toHaveLength(2);
    expect(clauses[0]).not.toHaveProperty('multi_match.fuzziness');
    expect(clauses[1]).toMatchObject({ multi_match: { fuzziness: 'AUTO', prefix_length: 1 } });
  });

  it('does not fuzz a query whose longest term is too short', () => {
    // At two edits "bar" matches "car", "bat" and "far".
    expect(buildTextClauses({ q: 'bar' }, TYPO)).toHaveLength(1);
    expect(buildTextClauses({ q: 'a bar' }, TYPO)).toHaveLength(1);
    expect(buildTextClauses({ q: 'the barre' }, TYPO)).toHaveLength(2);
  });

  it('does not fuzz at all when the administrator turned it off', () => {
    expect(buildTextClauses({ q: 'coffee' }, { ...TYPO, enabled: false })).toHaveLength(1);
  });
});

describe('geo', () => {
  const point = { lat: 51.5, lon: -0.12 };

  it('reads near-me as a radius and a place as an administrative fact', () => {
    // Deliberately different filters: a circle over a city clips its edges and
    // spills into the next one, so "in London" is `locationPath` rather than a
    // radius around a centroid.
    const radius = filterJson(
      { near: { latitude: 51.5, longitude: -0.12 } },
      {
        point,
        radiusKm: 5,
      },
    );
    expect(radius).toContain('geo_distance');
    expect(radius).toContain('5km');

    const place = filterJson({ locationId: 'loc-1' });
    expect(place).toContain('locationPath');
    expect(place).not.toContain('geo_distance');
  });

  it('reads a viewport as a bounding box, corners the right way round', () => {
    const filters = buildFilters(
      { bounds: { north: 52, south: 51, east: 0.1, west: -0.5 } },
      context(),
    );

    expect(filters).toContainEqual({
      geo_bounding_box: {
        location: {
          top_left: { lat: 52, lon: -0.5 },
          bottom_right: { lat: 51, lon: 0.1 },
        },
      },
    });
  });
});

describe('SRCH-3 filters', () => {
  it('asks "open now" as a term on the expanded ranges', () => {
    // The substitution the whole indexing design exists for: no per-document
    // time-zone arithmetic, and exact rather than a boolean somebody refreshed
    // an hour ago.
    expect(buildFilters({ openNow: true }, context())).toContainEqual({
      term: { openWindows: { value: NOW.toISOString() } },
    });
  });

  it('does not add an open-now clause when the filter is absent', () => {
    expect(filterJson({})).not.toContain('openWindows');
  });

  it('maps the column-backed filters', () => {
    const filters = buildFilters(
      {
        priceLevels: [1, 2],
        minRating: 4,
        venueCapable: true,
        badges: ['verified'],
        categoryIds: ['c1'],
        topicIds: ['t1'],
      },
      context(),
    );

    expect(filters).toContainEqual({ terms: { priceLevel: [1, 2] } });
    expect(filters).toContainEqual({ range: { rating: { gte: 4 } } });
    expect(filters).toContainEqual({ term: { venueCapable: true } });
    expect(filters).toContainEqual({ terms: { badges: ['verified'] } });
    expect(filters).toContainEqual({ terms: { categoryIds: ['c1'] } });
    expect(filters).toContainEqual({ terms: { topicIds: ['t1'] } });
  });

  it('reads `hasMedia` both ways', () => {
    // An empty array indexes as no value at all, so `exists` is exactly "has at
    // least one image" with no count to maintain.
    expect(buildFilters({ hasMedia: true }, context())).toContainEqual({
      exists: { field: 'imageIds' },
    });
    expect(filterJson({ hasMedia: false })).toContain('must_not');
  });

  it('reads a date window as one range, whichever bound is given', () => {
    expect(buildFilters({ dateFrom: '2026-09-10T00:00:00Z' }, context())).toContainEqual({
      range: { startsAt: { gte: '2026-09-10T00:00:00Z' } },
    });
    expect(buildFilters({ dateTo: '2026-09-11T00:00:00Z' }, context())).toContainEqual({
      range: { startsAt: { lte: '2026-09-11T00:00:00Z' } },
    });
  });

  it('splits the night band into two ranges over local minutes', () => {
    // On `startsAtLocalMinutes`, not on `startsAt`: "an evening event" means
    // evening where the event is.
    const filters = buildFilters({ timesOfDay: ['night'] }, context()) as {
      bool?: { should: unknown[] };
    }[];
    const band = filters.find((filter) => filter.bool !== undefined);

    expect(band?.bool?.should).toEqual([
      { range: { startsAtLocalMinutes: { gte: 1260, lt: 1440 } } },
      { range: { startsAtLocalMinutes: { gte: 0, lt: 300 } } },
    ]);
  });
});

describe('taxonomy-driven filters', () => {
  const catalogue = new Map<string, AttributeFilterMapping>([
    ['wifi', mapping()],
    ['parking', mapping({ field: 'parking', kind: 'terms', control: 'checkbox' })],
    ['capacity', mapping({ field: 'capacity', kind: 'range', control: 'slider' })],
    ['street.level', mapping({ field: 'street.level', kind: 'terms', control: 'checkbox' })],
  ]);

  it('writes each kind at the path the indexer wrote it to', () => {
    const filters = buildFilters(
      { attributes: { wifi: true, parking: ['street'], capacity: { min: 20, max: 100 } } },
      context({ attributes: catalogue }),
    );

    expect(filters).toContainEqual({ term: { 'attributes.bool.wifi': true } });
    expect(filters).toContainEqual({ terms: { 'attributes.terms.parking': ['street'] } });
    expect(filters).toContainEqual({
      range: { 'attributes.number.capacity': { gte: 20, lte: 100 } },
    });
  });

  it('folds a dotted attribute field the same way the indexer does', () => {
    expect(
      buildFilters(
        { attributes: { 'street.level': ['ground'] } },
        context({ attributes: catalogue }),
      ),
    ).toContainEqual({ terms: { 'attributes.terms.street_level': ['ground'] } });
  });

  it('refuses a filter the taxonomy does not have', () => {
    // A filter quietly dropped would tell the caller something false about the
    // results — worse than telling them the filter was wrong.
    expect(() =>
      buildFilters({ attributes: { jacuzzi: true } }, context({ attributes: catalogue })),
    ).toThrow(UnknownAttributeFilterError);
  });

  it('reads the value by the catalogued kind, not by its JSON type', () => {
    expect(() =>
      buildFilters({ attributes: { parking: true } }, context({ attributes: catalogue })),
    ).toThrow(AttributeFilterShapeError);
    expect(() =>
      buildFilters({ attributes: { wifi: ['yes'] } }, context({ attributes: catalogue })),
    ).toThrow(AttributeFilterShapeError);
    expect(() =>
      buildFilters({ attributes: { capacity: {} } }, context({ attributes: catalogue })),
    ).toThrow(AttributeFilterShapeError);
  });

  it('reads an open-ended range', () => {
    expect(
      buildFilters({ attributes: { capacity: { min: 20 } } }, context({ attributes: catalogue })),
    ).toContainEqual({ range: { 'attributes.number.capacity': { gte: 20 } } });
  });
});

describe('sort', () => {
  it('always ends in the id, so `search_after` is a total order', () => {
    // Without a tiebreaker two equally scored documents paginate in whatever
    // order a shard returned them, and one can appear twice or not at all.
    for (const sort of ['relevance', 'rating', 'newest', 'price_asc', 'price_desc'] as const) {
      const clauses = buildSort({ sort }, context());
      expect(clauses.at(-1)).toEqual({ id: { order: 'asc' } });
    }
  });

  it('sorts missing values last, not first', () => {
    // OpenSearch's default for a descending sort is `_first`, which would put
    // every unrated business above every rated one.
    expect(buildSort({ sort: 'rating' }, context())[0]).toEqual({
      rating: { order: 'desc', missing: '_last' },
    });
    expect(buildSort({ sort: 'price_asc' }, context())[0]).toEqual({
      priceMinor: { order: 'asc', missing: '_last' },
    });
  });

  it('measures distance from the resolved point', () => {
    const point = { lat: 51.5, lon: -0.12 };
    expect(buildSort({ sort: 'distance' }, context({ point }))[0]).toEqual({
      _geo_distance: { location: point, order: 'asc', unit: 'km' },
    });
  });

  it('falls back to relevance when no sort is named', () => {
    expect(buildSort({}, context())[0]).toEqual({ _score: { order: 'desc' } });
  });
});
