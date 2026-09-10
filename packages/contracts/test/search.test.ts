/**
 * The search vocabulary, its query rules and the two engines in front of the
 * index (`SRCH-1`, `SRCH-3`, `SRCH-5`; feature map §5).
 *
 * What each block pins, and why it is asserted here rather than in `apps/api`:
 *
 * - **Attribute field paths** — the indexer writes them and the query builder
 *   reads them. A derivation that lived in one of the two would produce a
 *   filter matching nothing, silently, the first time they disagreed; a dotted
 *   attribute key is the case that would actually cause it.
 * - **Query refinements** — the three combinations a caller can send that are
 *   individually valid and jointly meaningless. Each has to be a 400 on every
 *   surface that validates before sending, not only on the API.
 * - **Featured slots** — `SRCH-5`. The Super Admin previewing which slots a
 *   query pins and the API pinning them run this exact code, so the asymmetry
 *   ("a null dimension matches anything, a set one must match") is asserted
 *   from both sides.
 * - **Time-of-day bands** — the one band allowed to wrap past midnight. A band
 *   whose end is before its start is not an empty band, and a matcher that read
 *   it as one would drop every evening event from the "night" filter.
 * - **Synonyms** — the format is the analyzer's, and a rule that fails to parse
 *   takes down the whole analyzer and with it every search. The schema is the
 *   only thing standing between an admin console and that.
 */

import { describe, expect, it } from 'vitest';

import {
  ATTRIBUTE_FIELD_BUCKETS,
  attributeFieldLeaf,
  attributeFieldPath,
  featuredSlotMatches,
  MapBoundsSchema,
  normaliseSearchText,
  rankFeaturedSlots,
  SEARCH_ENTITY_TYPES,
  SearchAttributeFiltersSchema,
  SearchFeaturedSlotWriteSchema,
  SearchIndexRulesSchema,
  SearchQuerySchema,
  SearchSynonymsSchema,
  SearchVectorSchema,
  timeOfDayBandOf,
  timeOfDayRanges,
  TIME_OF_DAY_BANDS,
  TypoToleranceSchema,
  type SearchFeaturedSlot,
  type TimeOfDayBands,
} from '../src/search.js';
import { ATTRIBUTE_FILTER_KINDS, type AttributeFilterMapping } from '../src/taxonomy.js';
import { CONFIG_KEYS } from '../src/config-keys.js';

const mapping = (over: Partial<AttributeFilterMapping> = {}): AttributeFilterMapping => ({
  field: 'wifi',
  kind: 'boolean',
  control: 'toggle',
  position: 0,
  ...over,
});

describe('entity types', () => {
  it('are the five indexes PDD §5.1 names', () => {
    expect([...SEARCH_ENTITY_TYPES]).toEqual(['business', 'product', 'group', 'event', 'people']);
  });

  it('are exactly the keys `search.index_rules` toggles', () => {
    // A type with no rule could never be turned off; a rule with no type would
    // be a switch wired to nothing.
    const rules = CONFIG_KEYS.find((key) => key.key === 'search.index_rules');
    expect(rules?.default).toBeDefined();
    expect(Object.keys(rules?.default as object).toSorted()).toEqual([...SEARCH_ENTITY_TYPES].toSorted());
  });

  it('ships `people` off, because a dating profile is not a directory entry', () => {
    const parsed = SearchIndexRulesSchema.parse(
      CONFIG_KEYS.find((key) => key.key === 'search.index_rules')?.default,
    );
    expect(parsed.people).toBe(false);
    expect(parsed.business).toBe(true);
  });
});

describe('attribute field paths', () => {
  it('has a bucket for every filter kind the taxonomy allows', () => {
    // One dynamic template per bucket is what makes an admin-added attribute
    // filterable with no mapping change; a kind with no bucket would be an
    // attribute that can be catalogued and never indexed.
    expect(Object.keys(ATTRIBUTE_FIELD_BUCKETS).toSorted()).toEqual([...ATTRIBUTE_FILTER_KINDS].toSorted());
  });

  it.each([
    ['boolean', 'attributes.bool.wifi'],
    ['terms', 'attributes.terms.wifi'],
    ['range', 'attributes.number.wifi'],
  ] as const)('puts a %s attribute at %s', (kind, path) => {
    expect(attributeFieldPath(mapping({ kind }))).toBe(path);
  });

  it('folds a dotted field so the path stays three segments deep', () => {
    // `attributes.terms.parking.street` would be a nested object, and
    // `path_match: attributes.terms.*` matches one segment — so the dynamic
    // template would miss it and the value would land as an untyped object.
    expect(attributeFieldLeaf('parking.street')).toBe('parking_street');
    expect(attributeFieldPath(mapping({ field: 'parking.street', kind: 'terms' }))).toBe(
      'attributes.terms.parking_street',
    );
  });

  it('accepts the three filter value shapes and refuses an empty range', () => {
    expect(SearchAttributeFiltersSchema.safeParse({ wifi: true }).success).toBe(true);
    expect(SearchAttributeFiltersSchema.safeParse({ parking: ['street', 'lot'] }).success).toBe(true);
    expect(SearchAttributeFiltersSchema.safeParse({ capacity: { min: 20 } }).success).toBe(true);
    // A range with neither bound filters nothing while looking like a filter.
    expect(SearchAttributeFiltersSchema.safeParse({ capacity: {} }).success).toBe(false);
    expect(SearchAttributeFiltersSchema.safeParse({ parking: [] }).success).toBe(false);
  });

  it('refuses a key that is not a legal filter field', () => {
    expect(SearchAttributeFiltersSchema.safeParse({ 'Wi Fi': true }).success).toBe(false);
  });
});

describe('SearchQuery', () => {
  const point = { latitude: 51.5, longitude: -0.12 };

  it('accepts a bare keyword search', () => {
    expect(SearchQuerySchema.safeParse({ q: 'coffee' }).success).toBe(true);
  });

  it('refuses a radius and a viewport together', () => {
    // They are answers to different questions — "near me" and "what is on
    // screen" — and honouring both would silently pick one.
    const parsed = SearchQuerySchema.safeParse({
      near: point,
      bounds: { north: 52, south: 51, east: 0, west: -1 },
    });
    expect(parsed.success).toBe(false);
  });

  it('refuses a distance sort with nothing to measure from', () => {
    expect(SearchQuerySchema.safeParse({ sort: 'distance' }).success).toBe(false);
    expect(SearchQuerySchema.safeParse({ sort: 'distance', near: point }).success).toBe(true);
    expect(
      SearchQuerySchema.safeParse({
        sort: 'distance',
        locationId: '00000000-0000-4000-8000-000000000001',
      }).success,
    ).toBe(true);
  });

  it('refuses a date window that runs backwards', () => {
    expect(
      SearchQuerySchema.safeParse({
        dateFrom: '2026-09-10T00:00:00Z',
        dateTo: '2026-09-09T00:00:00Z',
      }).success,
    ).toBe(false);
  });

  it('refuses an unknown field', () => {
    // `.strict()`, so a client that invents `?openLate=true` is told rather
    // than served a search that quietly ignored it.
    expect(SearchQuerySchema.safeParse({ q: 'tea', openLate: true }).success).toBe(false);
  });
});

describe('MapBounds', () => {
  it('requires the southern edge at or below the northern one', () => {
    expect(MapBoundsSchema.safeParse({ north: 51, south: 52, east: 0, west: -1 }).success).toBe(false);
  });

  it('allows a viewport that crosses the antimeridian', () => {
    // `west > east` is how a Pacific viewport is spelled, and refusing it would
    // make that half of the map unsearchable. `geo_bounding_box` reads it the
    // same way.
    expect(MapBoundsSchema.safeParse({ north: 10, south: -10, east: -170, west: 170 }).success).toBe(
      true,
    );
  });
});

describe('normaliseSearchText', () => {
  it('folds case and collapses whitespace, and does nothing else', () => {
    expect(normaliseSearchText('  Best   COFFEE  ')).toBe('best coffee');
    // No stemming: the dashboard must count what the index searched for.
    expect(normaliseSearchText('coffees')).toBe('coffees');
  });
});

const slot = (over: Partial<SearchFeaturedSlot> = {}): SearchFeaturedSlot => ({
  id: '00000000-0000-4000-8000-00000000000a',
  entityType: 'business',
  entityId: '00000000-0000-4000-8000-00000000000b',
  query: null,
  categoryId: null,
  locationId: null,
  position: 0,
  startsAt: null,
  endsAt: null,
  note: 'launch partner',
  createdAt: '2026-09-01T00:00:00Z',
  updatedAt: '2026-09-01T00:00:00Z',
  ...over,
});

describe('featured slots (SRCH-5)', () => {
  const at = new Date('2026-09-10T12:00:00Z');

  it('matches a slot with no dimensions on any search of its type', () => {
    expect(featuredSlotMatches(slot(), { entityType: 'business', at })).toBe(true);
    expect(featuredSlotMatches(slot(), { entityType: 'product', at })).toBe(false);
  });

  it('does not fire a category slot on a search with no category', () => {
    // The asymmetry that keeps the label honest: "everything near me" is not a
    // coffee search, however much a coffee shop would like to be pinned in it.
    const pinned = slot({ categoryId: 'c1' });
    expect(featuredSlotMatches(pinned, { entityType: 'business', at })).toBe(false);
    expect(
      featuredSlotMatches(pinned, { entityType: 'business', categoryIds: ['c1'], at }),
    ).toBe(true);
  });

  it('matches a query slot only on the same normalised phrase', () => {
    const pinned = slot({ query: 'best coffee' });
    expect(featuredSlotMatches(pinned, { entityType: 'business', query: 'Best  COFFEE', at })).toBe(
      true,
    );
    expect(featuredSlotMatches(pinned, { entityType: 'business', query: 'coffee', at })).toBe(false);
    expect(featuredSlotMatches(pinned, { entityType: 'business', at })).toBe(false);
  });

  it('treats the window as half-open', () => {
    const ending = slot({ endsAt: at.toISOString() });
    expect(featuredSlotMatches(ending, { entityType: 'business', at })).toBe(false);
    const starting = slot({ startsAt: at.toISOString() });
    expect(featuredSlotMatches(starting, { entityType: 'business', at })).toBe(true);
  });

  it('ranks a more specific slot above a platform-wide one at position 0', () => {
    const platformWide = slot({ id: '00000000-0000-4000-8000-000000000001', position: 0 });
    const narrow = slot({
      id: '00000000-0000-4000-8000-000000000002',
      categoryId: 'c1',
      position: 9,
    });

    const ranked = rankFeaturedSlots([platformWide, narrow], {
      entityType: 'business',
      categoryIds: ['c1'],
      at,
    });

    expect(ranked.map((entry) => entry.id)).toEqual([narrow.id, platformWide.id]);
  });

  it('breaks a full tie on the id, so two runs cannot disagree', () => {
    const b = slot({ id: '00000000-0000-4000-8000-0000000000b0' });
    const a = slot({ id: '00000000-0000-4000-8000-0000000000a0' });
    expect(rankFeaturedSlots([b, a], { entityType: 'business', at }).map((s) => s.id)).toEqual([
      a.id,
      b.id,
    ]);
  });

  it('requires a reason on write and refuses a backwards window', () => {
    const base = {
      entityType: 'business' as const,
      entityId: '00000000-0000-4000-8000-00000000000b',
      note: 'launch partner',
    };
    expect(SearchFeaturedSlotWriteSchema.safeParse(base).success).toBe(true);
    expect(SearchFeaturedSlotWriteSchema.safeParse({ ...base, note: '' }).success).toBe(false);
    expect(
      SearchFeaturedSlotWriteSchema.safeParse({
        ...base,
        startsAt: '2026-09-10T00:00:00Z',
        endsAt: '2026-09-09T00:00:00Z',
      }).success,
    ).toBe(false);
  });
});

describe('time-of-day bands', () => {
  const bands: TimeOfDayBands = {
    morning: [300, 720],
    afternoon: [720, 1020],
    evening: [1020, 1260],
    night: [1260, 300],
  };

  it('covers the day with no gap', () => {
    for (let minute = 0; minute < 1440; minute += 1) {
      expect(timeOfDayBandOf(bands, minute)).toBeDefined();
    }
  });

  it('splits a wrapping band into two ranges', () => {
    expect(timeOfDayRanges(bands, 'night')).toEqual([
      [1260, 1440],
      [0, 300],
    ]);
    expect(timeOfDayRanges(bands, 'morning')).toEqual([[300, 720]]);
  });

  it('puts 23:00 and 02:00 in the same band', () => {
    expect(timeOfDayBandOf(bands, 23 * 60)).toBe('night');
    expect(timeOfDayBandOf(bands, 2 * 60)).toBe('night');
  });

  it('reads start === end as a retired band rather than a wrapping one', () => {
    expect(timeOfDayRanges({ ...bands, evening: [600, 600] }, 'evening')).toEqual([]);
  });

  it('names the four bands the filter panel renders', () => {
    expect([...TIME_OF_DAY_BANDS]).toEqual(['morning', 'afternoon', 'evening', 'night']);
  });
});

describe('administrator settings', () => {
  it('accepts both synonym formats and refuses a rule the analyzer would reject', () => {
    expect(SearchSynonymsSchema.safeParse(['tea, chai', 'ny => new york']).success).toBe(true);
    // Two arrows is not a rule the analyzer can read, and one bad rule takes
    // the whole analyzer — and therefore every search — down with it.
    expect(SearchSynonymsSchema.safeParse(['a => b => c']).success).toBe(false);
    expect(SearchSynonymsSchema.safeParse(['tea, , chai']).success).toBe(false);
    expect(SearchSynonymsSchema.safeParse(['tea, chai\nfoo, bar']).success).toBe(false);
  });

  it('ships no synonyms, because none is documented', () => {
    expect(CONFIG_KEYS.find((key) => key.key === 'search.synonyms')?.default).toEqual([]);
  });

  it('defaults typo tolerance to OpenSearch’s own length-scaled fuzziness', () => {
    const parsed = TypoToleranceSchema.parse(
      CONFIG_KEYS.find((key) => key.key === 'search.typo_tolerance')?.default,
    );
    expect(parsed).toMatchObject({ enabled: true, fuzziness: 'AUTO' });
    // Short terms exactly: at two edits "bar" matches "car", "bat" and "far".
    expect(parsed.minTermLength).toBeGreaterThanOrEqual(3);
  });

  it('refuses a vector field with no dimension behind it', () => {
    expect(SearchVectorSchema.safeParse({ enabled: false, dimension: null }).success).toBe(true);
    expect(SearchVectorSchema.safeParse({ enabled: true, dimension: null }).success).toBe(false);
    expect(SearchVectorSchema.safeParse({ enabled: true, dimension: 768 }).success).toBe(true);
  });

  it('ships the vector field off, so no model dimension is guessed', () => {
    expect(CONFIG_KEYS.find((key) => key.key === 'search.vector')?.default).toEqual({
      enabled: false,
      dimension: null,
    });
  });
});
