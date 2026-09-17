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
  buildAttributeValues,
  featuredSlotMatches,
  MapBoundsSchema,
  normaliseSearchText,
  rankFeaturedSlots,
  PUBLIC_SEARCH_TYPES,
  SEARCH_ENTITY_TYPES,
  SearchAttributeFiltersSchema,
  SearchFeaturedSlotWriteSchema,
  SearchIndexRulesSchema,
  SearchQuerySchema,
  SearchSynonymsSchema,
  coerceAttributeFilter,
  formatAttributeParam,
  parseAttributeParam,
  SearchVectorSchema,
  timeOfDayBandOf,
  timeOfDayRanges,
  TIME_OF_DAY_BANDS,
  TypoToleranceSchema,
  type AttributeFilterValue,
  type SearchFeaturedSlot,
  type TimeOfDayBands,
} from '../src/search.js';
import {
  ATTRIBUTE_FILTER_KINDS,
  type AttributeFilterMapping,
  type AttributeWithOptions,
} from '../src/taxonomy.js';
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
    expect(Object.keys(rules?.default as object).toSorted()).toEqual(
      [...SEARCH_ENTITY_TYPES].toSorted(),
    );
  });

  it('maintains `people` by default and never lets search return it', () => {
    // P65 · ADR-073: the row is a maintenance switch for the dating engine's
    // index; "not a directory entry" is enforced in code, not by a config row
    // an administrator could flip.
    const parsed = SearchIndexRulesSchema.parse(
      CONFIG_KEYS.find((key) => key.key === 'search.index_rules')?.default,
    );
    expect(parsed.people).toBe(true);
    expect(parsed.business).toBe(true);
    expect(PUBLIC_SEARCH_TYPES).not.toContain('people');
    expect([...PUBLIC_SEARCH_TYPES, 'people'].toSorted()).toEqual(
      [...SEARCH_ENTITY_TYPES].toSorted(),
    );
  });
});

describe('attribute field paths', () => {
  it('has a bucket for every filter kind the taxonomy allows', () => {
    // One dynamic template per bucket is what makes an admin-added attribute
    // filterable with no mapping change; a kind with no bucket would be an
    // attribute that can be catalogued and never indexed.
    expect(Object.keys(ATTRIBUTE_FIELD_BUCKETS).toSorted()).toEqual(
      [...ATTRIBUTE_FILTER_KINDS].toSorted(),
    );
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
    expect(SearchAttributeFiltersSchema.safeParse({ parking: ['street', 'lot'] }).success).toBe(
      true,
    );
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
    expect(MapBoundsSchema.safeParse({ north: 51, south: 52, east: 0, west: -1 }).success).toBe(
      false,
    );
  });

  it('allows a viewport that crosses the antimeridian', () => {
    // `west > east` is how a Pacific viewport is spelled, and refusing it would
    // make that half of the map unsearchable. `geo_bounding_box` reads it the
    // same way.
    expect(
      MapBoundsSchema.safeParse({ north: 10, south: -10, east: -170, west: 170 }).success,
    ).toBe(true);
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
    expect(featuredSlotMatches(pinned, { entityType: 'business', categoryIds: ['c1'], at })).toBe(
      true,
    );
  });

  it('matches a query slot only on the same normalised phrase', () => {
    const pinned = slot({ query: 'best coffee' });
    expect(featuredSlotMatches(pinned, { entityType: 'business', query: 'Best  COFFEE', at })).toBe(
      true,
    );
    expect(featuredSlotMatches(pinned, { entityType: 'business', query: 'coffee', at })).toBe(
      false,
    );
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

describe('attribute filters on a URL', () => {
  /*
   * A search has to be a link — shareable, bookmarkable, crawlable, cacheable —
   * which rules out a POST body and rules out a nested object in a query
   * string. `?attr=field:value` is the compromise, and these pin the one thing
   * that makes it safe: the *value* is not interpreted until the attribute's
   * catalogued kind says how to read it.
   */
  it('splits on the first colon, so a value may contain one', () => {
    expect(parseAttributeParam('hours:09:00-17:00')).toEqual({
      field: 'hours',
      raw: '09:00-17:00',
    });
  });

  it('refuses a parameter with no field or no value', () => {
    expect(parseAttributeParam('wifi')).toBeNull();
    expect(parseAttributeParam(':true')).toBeNull();
    expect(parseAttributeParam('wifi:')).toBeNull();
    expect(parseAttributeParam('Wi Fi:true')).toBeNull();
  });

  it('reads the same text differently for each kind', () => {
    // The whole reason the parse is split in two: `true` is a boolean for a
    // boolean attribute and the option key "true" for a terms one, and nothing
    // in the string says which.
    expect(coerceAttributeFilter('true', 'boolean')).toBe(true);
    expect(coerceAttributeFilter('true', 'terms')).toEqual(['true']);
  });

  it('refuses a boolean that is not true or false', () => {
    expect(coerceAttributeFilter('yes', 'boolean')).toBeNull();
    expect(coerceAttributeFilter('1', 'boolean')).toBeNull();
  });

  it('de-duplicates a terms list', () => {
    expect(coerceAttributeFilter('street,lot,street', 'terms')).toEqual(['street', 'lot']);
    expect(coerceAttributeFilter(' , ', 'terms')).toBeNull();
  });

  it('reads open-ended ranges and refuses a bare number', () => {
    expect(coerceAttributeFilter('20..100', 'range')).toEqual({ min: 20, max: 100 });
    expect(coerceAttributeFilter('20..', 'range')).toEqual({ min: 20 });
    expect(coerceAttributeFilter('..100', 'range')).toEqual({ max: 100 });
    // "capacity 20" reads as an equality somebody meant; answering it with an
    // unbounded range in one direction would be the wrong half of a guess.
    expect(coerceAttributeFilter('20', 'range')).toBeNull();
    expect(coerceAttributeFilter('..', 'range')).toBeNull();
    expect(coerceAttributeFilter('a..b', 'range')).toBeNull();
  });

  it('round-trips every shape through format and parse', () => {
    const cases: [string, AttributeFilterValue, AttributeFilterMapping['kind']][] = [
      ['wifi', true, 'boolean'],
      ['parking', ['street', 'lot'], 'terms'],
      ['capacity', { min: 20, max: 100 }, 'range'],
      ['capacity', { min: 20 }, 'range'],
      ['capacity', { max: 100 }, 'range'],
    ];

    for (const [field, value, kind] of cases) {
      const param = formatAttributeParam(field, value);
      const parsed = parseAttributeParam(param);
      expect(parsed).not.toBeNull();
      expect(coerceAttributeFilter(parsed!.raw, kind)).toEqual(value);
    }
  });
});

describe('buildAttributeValues — the indexer half of the filter contract', () => {
  const attribute = (over: Partial<AttributeWithOptions> = {}): AttributeWithOptions =>
    ({
      id: 'a1',
      groupId: 'g1',
      key: 'parking',
      label: 'Parking',
      type: 'multi_select',
      filterMapping: mapping({ field: 'parking', kind: 'terms', control: 'checkbox' }),
      position: 0,
      status: 'active',
      createdAt: '2026-09-01T00:00:00Z',
      updatedAt: '2026-09-01T00:00:00Z',
      options: [
        {
          id: 'o1',
          attributeId: 'a1',
          key: 'street',
          label: 'Street',
          position: 0,
          status: 'active',
          createdAt: '2026-09-01T00:00:00Z',
          updatedAt: '2026-09-01T00:00:00Z',
        },
        {
          id: 'o2',
          attributeId: 'a1',
          key: 'lot',
          label: 'Lot',
          position: 1,
          status: 'active',
          createdAt: '2026-09-01T00:00:00Z',
          updatedAt: '2026-09-01T00:00:00Z',
        },
      ],
      ...over,
    }) as AttributeWithOptions;

  it('stores an option by its key, not by the id the answer holds', () => {
    // The two vocabularies meet here: a row stores ids so a rename does not
    // unset it, and a URL carries keys so a link is readable and durable.
    const values = buildAttributeValues(
      [{ attributeId: 'a1', value: ['o2', 'o1'] }],
      [attribute()],
    );
    expect(values.terms.parking).toEqual(['lot', 'street']);
  });

  it('drops an option id the catalogue no longer has', () => {
    const values = buildAttributeValues(
      [{ attributeId: 'a1', value: ['o1', 'gone'] }],
      [attribute()],
    );
    expect(values.terms.parking).toEqual(['street']);
  });

  it('reads a single_select answer as a one-element list', () => {
    const single = attribute({ type: 'single_select' });
    const values = buildAttributeValues([{ attributeId: 'a1', value: 'o2' }], [single]);
    expect(values.terms.parking).toEqual(['lot']);
  });

  it('puts a boolean and a number in their own buckets', () => {
    const wifi = attribute({
      id: 'a2',
      key: 'wifi',
      type: 'boolean',
      filterMapping: mapping({ field: 'wifi', kind: 'boolean', control: 'toggle' }),
      options: [],
    });
    const capacity = attribute({
      id: 'a3',
      key: 'capacity',
      type: 'number',
      filterMapping: mapping({ field: 'capacity', kind: 'range', control: 'slider' }),
      options: [],
    });

    const values = buildAttributeValues(
      [
        { attributeId: 'a2', value: true },
        { attributeId: 'a3', value: 40 },
      ],
      [wifi, capacity],
    );

    expect(values).toEqual({ bool: { wifi: true }, terms: {}, number: { capacity: 40 } });
  });

  it('indexes nothing for an attribute the taxonomy does not make filterable', () => {
    // A null mapping is the taxonomy saying "a business displays this, nobody
    // searches on it".
    const display = attribute({ filterMapping: null });
    expect(buildAttributeValues([{ attributeId: 'a1', value: ['o1'] }], [display])).toEqual({
      bool: {},
      terms: {},
      number: {},
    });
  });

  it('drops an answer whose type no longer matches, rather than failing the document', () => {
    // A stale `jsonb` value must not take a whole listing out of search.
    const wifi = attribute({
      id: 'a2',
      type: 'boolean',
      filterMapping: mapping({ field: 'wifi', kind: 'boolean', control: 'toggle' }),
      options: [],
    });
    expect(buildAttributeValues([{ attributeId: 'a2', value: 'yes' }], [wifi]).bool).toEqual({});
  });

  it('writes to the same path the query builder reads', () => {
    // The property the whole pair exists for.
    const wifi = attribute({
      id: 'a2',
      type: 'boolean',
      filterMapping: mapping({ field: 'wifi', kind: 'boolean', control: 'toggle' }),
      options: [],
    });
    const values = buildAttributeValues([{ attributeId: 'a2', value: true }], [wifi]);
    const path = attributeFieldPath(wifi.filterMapping as AttributeFilterMapping);

    expect(path).toBe('attributes.bool.wifi');
    expect(Object.keys(values.bool)).toEqual([path.split('.').at(-1)]);
  });
});
