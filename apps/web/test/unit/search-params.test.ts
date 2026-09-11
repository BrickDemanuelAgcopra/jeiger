/**
 * The search URL — `SRCH-1`, `SRCH-3`.
 *
 * A search has to be a **link**, which makes the round trip the property worth
 * protecting: whatever `searchParamsToQuery` reads, `queryToSearchParams` must
 * write back, or a shared URL runs a different search from the one somebody
 * saw. Everything else here is a specific way that can go wrong.
 */

import { describe, expect, it } from 'vitest';
import { SearchQuerySchema, type SearchQuery } from '@jeiger/contracts';

import {
  activeFilterCount,
  queryToSearchParams,
  searchParamsToQuery,
  selectedTypes,
  toggleSearchParam,
  withSearchParam,
} from '@/lib/search-params';

/** Every field `SearchQuery` has, with a value, minus the pairs it forbids. */
const FULL: SearchQuery = {
  q: 'ramen',
  types: ['business', 'product'],
  categoryIds: ['11111111-1111-4111-8111-111111111111'],
  topicIds: ['22222222-2222-4222-8222-222222222222'],
  locationId: '33333333-3333-4333-8333-333333333333',
  near: { latitude: 51.5, longitude: -0.12 },
  radiusKm: 5,
  openNow: true,
  priceLevels: [1, 2],
  minRating: 4,
  venueCapable: false,
  badges: ['claimed', 'verified'],
  hasMedia: true,
  dateFrom: '2026-09-01T00:00:00.000Z',
  dateTo: '2026-09-30T00:00:00.000Z',
  formats: ['online', 'hybrid'],
  timesOfDay: ['evening'],
  sort: 'distance',
  cursor: 'opaque-cursor',
  limit: 20,
};

describe('the round trip', () => {
  it('writes every field back and reads it unchanged', () => {
    const back = searchParamsToQuery(queryToSearchParams(FULL));

    expect(back.query).toEqual(FULL);
    expect(back.ignored).toEqual([]);
  });

  it('round-trips a viewport, which is the other half of the mutually exclusive pair', () => {
    // `near` and `bounds` cannot both be present — `SearchQuerySchema` refuses
    // it — so the two are exercised separately rather than in one fixture.
    const withBounds: SearchQuery = {
      q: 'bars',
      bounds: { north: 51.6, south: 51.4, east: 0.1, west: -0.3 },
    };

    expect(searchParamsToQuery(queryToSearchParams(withBounds)).query).toEqual(withBounds);
  });

  it('carries attribute filters through untouched, commas and all', () => {
    // A terms filter carries its own commas, so the parameter is repeated and
    // never comma-joined — joining would turn one filter into two malformed ones.
    const attributes = ['parking:street,lot', 'wifi:true'];
    const params = queryToSearchParams({}, attributes);

    expect(params.getAll('attr')).toEqual(attributes);
    expect(searchParamsToQuery(params).attributes).toEqual(attributes);
  });

  it('produces a query the shared schema accepts', () => {
    // The point of the round trip: what comes out goes to `apps/api`, which
    // validates with this exact schema.
    expect(SearchQuerySchema.safeParse(searchParamsToQuery(queryToSearchParams(FULL)).query).success).toBe(
      true,
    );
  });
});

describe('booleans', () => {
  it('reads false as false', () => {
    // `Boolean('false')` is `true`, which would make `?openNow=false` mean
    // "open now". The API's DTO declares these as a two-value string enum for
    // exactly this reason.
    expect(searchParamsToQuery(new URLSearchParams('openNow=false')).query.openNow).toBe(false);
  });

  it('ignores a value that is neither', () => {
    expect(searchParamsToQuery(new URLSearchParams('openNow=yes')).query.openNow).toBeUndefined();
  });
});

describe('lists', () => {
  it('accepts a repeated parameter, a comma-separated one, and a single value', () => {
    // All three are conventions a person or a client might use, and the API's
    // own `QueryArray` accepts all three.
    for (const raw of ['types=business&types=product', 'types=business,product']) {
      expect(searchParamsToQuery(new URLSearchParams(raw)).query.types).toEqual([
        'business',
        'product',
      ]);
    }

    expect(searchParamsToQuery(new URLSearchParams('types=business')).query.types).toEqual([
      'business',
    ]);
  });

  it('drops a member that is not a real entity type rather than failing', () => {
    const { query } = searchParamsToQuery(new URLSearchParams('types=business,unicorn'));
    expect(query.types).toEqual(['business']);
  });

  it('drops the filter entirely when nothing in it survives', () => {
    expect(searchParamsToQuery(new URLSearchParams('types=unicorn')).query.types).toBeUndefined();
  });
});

describe('a malformed URL widens the search, and never errors', () => {
  it('ignores a non-numeric rating and reports it', () => {
    const { query, ignored } = searchParamsToQuery(new URLSearchParams('q=tea&minRating=banana'));

    expect(query).toEqual({ q: 'tea' });
    expect(ignored).toContain('minRating');
  });

  it('drops a partial viewport, naming all four edges', () => {
    // Three edges is not a viewport, and reporting the one that is missing
    // would be reporting the wrong thing: the whole filter was dropped.
    const { query, ignored } = searchParamsToQuery(new URLSearchParams('north=52&south=51&east=0'));

    expect(query.bounds).toBeUndefined();
    expect(ignored).toEqual(expect.arrayContaining(['north', 'south', 'east', 'west']));
  });

  it('shrinks rather than failing when two fields the schema forbids together are present', () => {
    // A radius around a point *and* a viewport. One of them has to go, and the
    // result is still a valid search rather than an error page.
    const raw = 'lat=51.5&lon=-0.12&north=52&south=51&east=1&west=-1';
    const { query, ignored } = searchParamsToQuery(new URLSearchParams(raw));

    expect(SearchQuerySchema.safeParse(query).success).toBe(true);
    expect(ignored.length).toBeGreaterThan(0);
  });

  it('drops a distance sort that has nothing to measure from', () => {
    // `SearchQuerySchema` refines this: sorting by distance needs a point.
    const { query } = searchParamsToQuery(new URLSearchParams('sort=distance'));

    expect(query.sort).toBeUndefined();
    expect(SearchQuerySchema.safeParse(query).success).toBe(true);
  });

  it('drops a backwards date window', () => {
    const raw = 'dateFrom=2026-09-30T00:00:00.000Z&dateTo=2026-09-01T00:00:00.000Z';
    expect(SearchQuerySchema.safeParse(searchParamsToQuery(new URLSearchParams(raw)).query).success).toBe(
      true,
    );
  });

  it('answers an empty query for input it cannot make sense of at all', () => {
    expect(searchParamsToQuery(new URLSearchParams('')).query).toEqual({});
  });
});

describe('editing the URL', () => {
  it('drops the cursor on every change', () => {
    // A cursor encodes a position in the *previous* result set, so carrying it
    // across a filter change pages into a list that no longer exists.
    const before = new URLSearchParams('q=tea&cursor=abc');

    expect(withSearchParam(before, 'openNow', 'true').get('cursor')).toBeNull();
    expect(toggleSearchParam(before, 'types', 'business').get('cursor')).toBeNull();
  });

  it('toggles a value in and out of a repeated parameter', () => {
    const on = toggleSearchParam(new URLSearchParams(), 'types', 'business');
    expect(on.getAll('types')).toEqual(['business']);

    expect(toggleSearchParam(on, 'types', 'business').getAll('types')).toEqual([]);
  });

  it('splits a comma-separated value before toggling within it', () => {
    const params = new URLSearchParams('types=business,product');
    expect(toggleSearchParam(params, 'types', 'product').getAll('types')).toEqual(['business']);
  });

  it('removes a parameter when given an empty string', () => {
    const params = new URLSearchParams('minRating=4');
    expect(withSearchParam(params, 'minRating', undefined).get('minRating')).toBeNull();
  });
});

describe('activeFilterCount', () => {
  it('counts filters and not the query, the sort, the cursor or the page size', () => {
    const params = new URLSearchParams('q=tea&sort=rating&cursor=abc&limit=20&openNow=true');
    expect(activeFilterCount(params)).toBe(1);
  });

  it('counts a viewport once, not four times', () => {
    // "4 filters" for having panned a map is a number nobody can act on.
    const params = new URLSearchParams('north=52&south=51&east=1&west=-1');
    expect(activeFilterCount(params)).toBe(1);
  });
});

describe('selectedTypes', () => {
  it('is every type when the query names none — that is what makes SRCH-1 global', () => {
    expect(selectedTypes({})).toEqual(['business', 'product', 'group', 'event', 'people']);
  });

  it('is what the query names when it names some', () => {
    expect(selectedTypes({ types: ['event'] })).toEqual(['event']);
  });
});
