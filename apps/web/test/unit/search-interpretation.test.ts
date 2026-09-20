/**
 * Pinning a natural-language interpretation into the URL (`SRCH-2` · P83d).
 *
 * This is the one rule two surfaces apply: the "understood as" chips turn a
 * removal into a URL with it, and voice search builds its destination with it
 * rather than paying for a second model call on `?nl=true`. A second copy could
 * decide differently about the one thing that matters — whether a filter the
 * *reader* set can be overwritten by one a model guessed — so it lives in
 * `lib/search-params.ts` beside the rest of the URL vocabulary and is tested
 * here.
 */

import { describe, expect, it } from 'vitest';
import type { SearchInterpretation } from '@jeiger/contracts';

import {
  INTERPRETED_FIELDS,
  interpretedFields,
  pinInterpretation,
  searchParamsToQuery,
} from '@/lib/search-params';

const CATEGORY = '2f1b0a4e-6a5d-4b2c-9c1e-7d8f9a0b1c2d';
const OTHER_CATEGORY = '9a8b7c6d-5e4f-4a3b-8c2d-1e0f9a8b7c6d';
const LOCATION = 'c3d4e5f6-0a1b-4c2d-9e3f-4a5b6c7d8e9f';

function interpretation(overrides: Partial<SearchInterpretation> = {}): SearchInterpretation {
  return { text: 'cheap italian open now', inferred: [], ...overrides };
}

describe('which fields an interpretation filled in', () => {
  it('is empty when the model resolved nothing', () => {
    // The normal outcome of an ordinary phrase: anything the API could not
    // resolve against this deployment's taxonomy and geography is dropped
    // rather than guessed (PRD §12 q568).
    expect(interpretedFields(interpretation())).toEqual([]);
  });

  it('lists them in catalogue order, whatever order the API sent', () => {
    const fields = interpretedFields(
      interpretation({ openNow: true, categoryIds: [CATEGORY], minRating: 4 }),
    );
    expect(fields).toEqual(['categoryIds', 'openNow', 'minRating']);
    // …which is the catalogue's order, not the object's.
    expect(fields).toEqual(INTERPRETED_FIELDS.filter((field) => fields.includes(field)));
  });
});

describe('pinning it into the URL', () => {
  it('writes every part explicitly and drops the `nl` flag', () => {
    const pinned = pinInterpretation(
      new URLSearchParams({ q: 'cheap italian open now', nl: 'true' }),
      interpretation({ categoryIds: [CATEGORY], openNow: true, priceLevels: [1, 2] }),
    );

    expect(pinned.get('nl')).toBeNull();
    expect(pinned.get('q')).toBe('cheap italian open now');
    expect(pinned.get('categoryIds')).toBe(CATEGORY);
    expect(pinned.get('openNow')).toBe('true');
    expect(pinned.getAll('priceLevels')).toEqual(['1', '2']);
  });

  it('leaves out the one field a chip removed, and keeps the rest', () => {
    const pinned = pinInterpretation(
      new URLSearchParams({ q: 'x', nl: 'true' }),
      interpretation({ categoryIds: [CATEGORY], openNow: true }),
      'openNow',
    );

    expect(pinned.get('categoryIds')).toBe(CATEGORY);
    expect(pinned.get('openNow')).toBeNull();
  });

  it('never overwrites a filter the reader set themselves', () => {
    /*
     * The rule that matters, and the one a second copy would get wrong. The
     * API's `mergeInterpretation` lets an explicit query field win over an
     * inferred one; if this disagreed, removing a chip would silently replace
     * the reader's own category with the model's guess.
     */
    const pinned = pinInterpretation(
      new URLSearchParams({ q: 'x', categoryIds: OTHER_CATEGORY, nl: 'true' }),
      interpretation({ categoryIds: [CATEGORY] }),
    );

    expect(pinned.getAll('categoryIds')).toEqual([OTHER_CATEGORY]);
  });

  it('drops the cursor, because it names a position in the previous results', () => {
    const pinned = pinInterpretation(
      new URLSearchParams({ q: 'x', cursor: 'abc', nl: 'true' }),
      interpretation({ openNow: true }),
    );

    expect(pinned.get('cursor')).toBeNull();
  });

  it('supplies `q` from the phrase when the URL carried none — voice search', () => {
    // The voice path builds its destination from a transcript and an
    // interpretation and has no address bar to start from.
    const pinned = pinInterpretation(
      new URLSearchParams(),
      interpretation({ text: 'somewhere for brunch', types: ['business'] }),
    );

    expect(pinned.get('q')).toBe('somewhere for brunch');
    expect(pinned.getAll('types')).toEqual(['business']);
  });

  it('produces a URL the page parses back into the same filters', () => {
    /*
     * The round trip is the point: a pinned interpretation has to be an
     * *ordinary* search from then on, handled by the filter panel like any
     * other. If `pinInterpretation` wrote a shape `searchParamsToQuery` did
     * not recognise, the chips would come off and the filters would go with
     * them.
     */
    const pinned = pinInterpretation(
      new URLSearchParams({ q: 'cheap italian', nl: 'true' }),
      interpretation({
        categoryIds: [CATEGORY],
        locationId: LOCATION,
        openNow: true,
        minRating: 4,
        types: ['business'],
      }),
    );

    const { query, ignored } = searchParamsToQuery(pinned);

    expect(ignored).toEqual([]);
    expect(query.q).toBe('cheap italian');
    expect(query.categoryIds).toEqual([CATEGORY]);
    expect(query.locationId).toBe(LOCATION);
    expect(query.openNow).toBe(true);
    expect(query.minRating).toBe(4);
    expect(query.types).toEqual(['business']);
  });
});
