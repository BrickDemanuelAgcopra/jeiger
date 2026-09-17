/**
 * `buildPeopleQuery` (P65 · `DATE-2`; ADR-073 §4): the three filter layers,
 * which of them relaxation drops, and the exact clauses each preference
 * becomes. The integration suite runs these bodies against OpenSearch.
 */

import { describe, expect, it } from 'vitest';
import { birthDaysRangeForAges, PEOPLE_FIELDS } from '@jeiger/contracts';

import {
  buildPeopleQuery,
  hardFilters,
  peopleField,
  preferenceFilters,
  type PeopleQueryInput,
} from '../../../src/modules/dating/candidates/people-query.builder.js';
import { BOB, LONDON, NOW, VIEWER } from './support/dating-fakes.js';

function input(overrides: Partial<PeopleQueryInput> = {}): PeopleQueryInput {
  return {
    viewer: {
      userId: VIEWER,
      ageYears: 30,
      gender: 'woman',
      seeking: ['man'],
      interests: ['hiking'],
      location: LONDON,
    },
    basic: {
      ageMin: 25,
      ageMax: 35,
      distanceKm: 50,
      verifiedOnly: true,
      languages: ['en'],
      similarInterests: true,
      showOthersWhenExhausted: false,
    },
    distanceKm: 50,
    advanced: { drinking: ['never'], height: { min: 170, max: 190 } },
    advancedKinds: new Map([
      ['drinking', 'select'],
      ['height', 'number'],
    ]),
    ethnicity: ['x'],
    excludeIds: [BOB],
    size: 500,
    now: NOW,
    relaxed: false,
    ...overrides,
  };
}

describe('peopleField', () => {
  it('spells the path the document builder writes', () => {
    expect(peopleField('terms', 'gender')).toBe('attributes.terms.gender');
    expect(peopleField('number', PEOPLE_FIELDS.birthDays)).toBe('attributes.number.birth_days');
    expect(peopleField('bool', PEOPLE_FIELDS.priority)).toBe('attributes.bool.priority');
  });
});

describe('hardFilters', () => {
  it('always filters searchable people within the distance, excluding the viewer and the excluded', () => {
    const body = buildPeopleQuery(input());
    const query = body['query'] as { bool: { filter: unknown[]; must_not: unknown[] } };
    expect(query.bool.filter).toContainEqual({ term: { searchable: true } });
    expect(query.bool.filter).toContainEqual({ term: { entityType: 'people' } });
    expect(query.bool.filter).toContainEqual({
      geo_distance: { distance: '50km', location: LONDON },
    });
    expect(query.bool.must_not).toEqual([{ ids: { values: [VIEWER, BOB] } }]);
  });

  it('applies the viewer’s gender preference and the two mutual-fit clauses', () => {
    const filters = hardFilters(input());
    expect(filters).toContainEqual({ terms: { 'attributes.terms.gender': ['man'] } });
    expect(filters).toContainEqual({
      bool: {
        should: [
          { bool: { must_not: { exists: { field: 'attributes.terms.seeking' } } } },
          { term: { 'attributes.terms.seeking': 'woman' } },
        ],
        minimum_should_match: 1,
      },
    });
    expect(filters).toContainEqual({
      bool: {
        should: [
          { bool: { must_not: { exists: { field: 'attributes.number.pref_age_min' } } } },
          { range: { 'attributes.number.pref_age_min': { lte: 30 } } },
        ],
        minimum_should_match: 1,
      },
    });
    expect(filters).toContainEqual({
      bool: {
        should: [
          { bool: { must_not: { exists: { field: 'attributes.number.pref_age_max' } } } },
          { range: { 'attributes.number.pref_age_max': { gte: 30 } } },
        ],
        minimum_should_match: 1,
      },
    });
  });

  it('a viewer with no gender preference filters no gender; one with no gender or age is admitted only by candidates who set no band', () => {
    const filters = hardFilters(
      input({
        viewer: {
          userId: VIEWER,
          ageYears: undefined,
          gender: undefined,
          seeking: [],
          interests: [],
          location: LONDON,
        },
      }),
    );
    expect(filters.some((f) => JSON.stringify(f).includes('attributes.terms.gender'))).toBe(false);
    expect(filters).toContainEqual({
      bool: {
        should: [{ bool: { must_not: { exists: { field: 'attributes.terms.seeking' } } } }],
        minimum_should_match: 1,
      },
    });
    expect(filters).toContainEqual({
      bool: {
        should: [{ bool: { must_not: { exists: { field: 'attributes.number.pref_age_min' } } } }],
        minimum_should_match: 1,
      },
    });
  });
});

describe('preferenceFilters', () => {
  it('turns each basic filter into its clause', () => {
    const filters = preferenceFilters(input());
    expect(filters).toContainEqual({
      range: { 'attributes.number.birth_days': birthDaysRangeForAges({ min: 25, max: 35 }, NOW) },
    });
    expect(filters).toContainEqual({ term: { verified: true } });
    expect(filters).toContainEqual({ terms: { 'attributes.terms.languages': ['en'] } });
    expect(filters).toContainEqual({ terms: { 'attributes.terms.interests': ['hiking'] } });
  });

  it('turns an advanced select into terms, an advanced number into a range, and ethnicity into terms', () => {
    const filters = preferenceFilters(input());
    expect(filters).toContainEqual({ terms: { 'attributes.terms.drinking': ['never'] } });
    expect(filters).toContainEqual({
      range: { 'attributes.number.height': { gte: 170, lte: 190 } },
    });
    expect(filters).toContainEqual({ terms: { 'attributes.terms.ethnicity': ['x'] } });
  });

  it('applies nothing for defaults, and no ethnicity when it is not granted', () => {
    const filters = preferenceFilters(
      input({
        basic: {
          ageMin: null,
          ageMax: null,
          distanceKm: null,
          verifiedOnly: false,
          languages: [],
          similarInterests: false,
          showOthersWhenExhausted: true,
        },
        advanced: {},
        advancedKinds: new Map(),
        ethnicity: undefined,
      }),
    );
    expect(filters).toEqual([]);
  });

  it('skips an advanced filter whose kind is unknown or whose shape does not match', () => {
    const filters = preferenceFilters(
      input({
        advanced: { drinking: { min: 1 }, height: ['tall'], smoking: ['no'] },
        advancedKinds: new Map([
          ['drinking', 'select'],
          ['height', 'number'],
        ]),
        ethnicity: undefined,
      }),
    );
    expect(filters.some((f) => JSON.stringify(f).includes('drinking'))).toBe(false);
    expect(filters.some((f) => JSON.stringify(f).includes('height'))).toBe(false);
    expect(filters.some((f) => JSON.stringify(f).includes('smoking'))).toBe(false);
  });
});

describe('buildPeopleQuery', () => {
  it('keeps the hard layer and the distance, and drops every preference, when relaxed', () => {
    const strict = buildPeopleQuery(input()) as { query: { bool: { filter: unknown[] } } };
    const relaxed = buildPeopleQuery(input({ relaxed: true })) as {
      query: { bool: { filter: unknown[] } };
    };
    expect(relaxed.query.bool.filter).toEqual(hardFilters(input()));
    expect(strict.query.bool.filter.length).toBeGreaterThan(relaxed.query.bool.filter.length);
    expect(relaxed.query.bool.filter).toContainEqual({
      geo_distance: { distance: '50km', location: LONDON },
    });
  });

  it('retrieves nearest-first with a stable tiebreak, sized by the pool, reading only what ranking needs', () => {
    const body = buildPeopleQuery(input());
    expect(body['size']).toBe(500);
    expect(body['track_total_hits']).toBe(false);
    expect(body['_source']).toEqual(['attributes', 'verified', 'updatedAt']);
    expect(body['sort']).toEqual([
      { _geo_distance: { location: LONDON, order: 'asc', unit: 'km' } },
      { id: { order: 'asc' } },
    ]);
  });
});
