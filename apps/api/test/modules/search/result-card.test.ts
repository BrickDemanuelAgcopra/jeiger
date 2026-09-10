/**
 * One search hit → one `BIZ-6` result card.
 *
 * The half of the open-now design that runs at *read* time. The document
 * carries the concrete UTC intervals its schedule expands to; which of the four
 * states a card shows is a question about *now*, and getting the precedence
 * wrong here would print "Closed" on a business that shut permanently last year
 * — or "Open" on one whose closure the index already knows about.
 *
 * The rest pins the fields `BIZ-6` enumerates: rating, review count, price,
 * categories, distance, open/closed, sponsored label, badges, highlights and
 * media, all from one document and the caller's own point, with no second read
 * of any store.
 */

import { describe, expect, it } from 'vitest';

import type { SearchHit } from '../../../src/modules/search/index/search-index.service.js';
import {
  openStateOf,
  toResultCard,
} from '../../../src/modules/search/query/result-card.presenter.js';

const NOW = new Date('2026-09-10T12:00:00.000Z');

function hit(source: Record<string, unknown>, highlight: Record<string, string[]> = {}): SearchHit {
  return {
    id: String(source.id ?? 'b1'),
    index: 'test_business_index',
    score: 1,
    sort: [1, 'b1'],
    source: { id: 'b1', entityType: 'business', slug: 's', name: 'Blue Bottle', ...source },
    highlight,
  };
}

const window = (gte: string, lt: string) => ({ gte, lt });

describe('open state', () => {
  it('is null when the document carries no hours at all', () => {
    // "We do not know when this place is open" and "this place is shut" are
    // different things, and only one of them belongs on a card.
    expect(openStateOf({}, NOW)).toBeNull();
  });

  it('is open inside a window, and says when it closes', () => {
    const state = openStateOf(
      { openWindows: [window('2026-09-10T08:00:00Z', '2026-09-10T17:00:00Z')] },
      NOW,
    );

    expect(state).toEqual({
      state: 'open',
      closesAt: '2026-09-10T17:00:00Z',
      opensAt: null,
    });
  });

  it('is closed outside every window, and says when it next opens', () => {
    const state = openStateOf(
      {
        openWindows: [
          window('2026-09-09T08:00:00Z', '2026-09-09T17:00:00Z'),
          window('2026-09-11T08:00:00Z', '2026-09-11T17:00:00Z'),
          window('2026-09-12T08:00:00Z', '2026-09-12T17:00:00Z'),
        ],
      },
      NOW,
    );

    expect(state?.state).toBe('closed');
    // The *earliest* future window, not the first in the array.
    expect(state?.opensAt).toBe('2026-09-11T08:00:00Z');
  });

  it('treats a window as half-open at both ends', () => {
    const closing = window('2026-09-10T08:00:00Z', NOW.toISOString());
    expect(openStateOf({ openWindows: [closing] }, NOW)?.state).toBe('closed');

    const opening = window(NOW.toISOString(), '2026-09-10T17:00:00Z');
    expect(openStateOf({ openWindows: [opening] }, NOW)?.state).toBe('open');
  });

  it('says "temporarily closed" when a closure covers now', () => {
    // A closure produces no window at all — `openingWindows` drops a closed
    // date — so without the closure ranges beside them the card could not tell
    // this from an ordinary closed day.
    const state = openStateOf(
      {
        openWindows: [window('2026-09-20T08:00:00Z', '2026-09-20T17:00:00Z')],
        temporaryClosures: [window('2026-09-08T00:00:00Z', '2026-09-15T00:00:00Z')],
      },
      NOW,
    );

    expect(state?.state).toBe('closed_temporarily');
    expect(state?.opensAt).toBe('2026-09-20T08:00:00Z');
  });

  it('lets a permanent closure beat everything, and reports no reopening', () => {
    // Reporting one would contradict the decision — the rule
    // `evaluateOpenState` follows.
    const state = openStateOf(
      {
        openWindows: [window('2026-09-10T08:00:00Z', '2026-09-10T17:00:00Z')],
        temporaryClosures: [window('2026-09-08T00:00:00Z', '2026-09-15T00:00:00Z')],
        permanentlyClosedFrom: '2026-09-01',
      },
      NOW,
    );

    expect(state).toEqual({ state: 'closed_permanently', closesAt: null, opensAt: null });
  });

  it('ignores a permanent closure that has not started yet', () => {
    const state = openStateOf(
      {
        openWindows: [window('2026-09-10T08:00:00Z', '2026-09-10T17:00:00Z')],
        permanentlyClosedFrom: '2026-12-01',
      },
      NOW,
    );

    expect(state?.state).toBe('open');
  });
});

describe('the card', () => {
  it('carries every BIZ-6 field from the document', () => {
    const card = toResultCard(
      hit({
        description: 'Coffee',
        categoryIds: ['c1'],
        categorySlugs: ['coffee'],
        categoryLabels: ['Coffee'],
        tags: ['espresso'],
        badges: ['verified'],
        highlights: ['dog_friendly'],
        imageIds: ['m1', 'm2'],
        rating: 4.5,
        reviewCount: 12,
        priceLevel: 2,
        venueCapable: true,
        venueCapacity: 40,
        claimed: true,
        verified: true,
        location: { lat: 51.5, lon: -0.12 },
        locationId: 'loc-1',
      }),
      { point: null, sponsored: false, now: NOW },
    );

    expect(card).toMatchObject({
      entityType: 'business',
      name: 'Blue Bottle',
      categories: [{ id: 'c1', slug: 'coffee', label: 'Coffee' }],
      tags: ['espresso'],
      badges: ['verified'],
      highlights: ['dog_friendly'],
      imageIds: ['m1', 'm2'],
      rating: 4.5,
      reviewCount: 12,
      sponsored: false,
      coordinates: { latitude: 51.5, longitude: -0.12 },
      business: { priceLevel: 2, venueCapable: true, venueCapacity: 40, claimed: true },
    });
  });

  it('measures distance only when the caller gave a point', () => {
    const source = { location: { lat: 51.5074, lon: -0.1278 } };

    expect(toResultCard(hit(source), { point: null, sponsored: false, now: NOW }).distanceKm).toBe(
      null,
    );

    const near = toResultCard(hit(source), {
      point: { lat: 51.5, lon: -0.12 },
      sponsored: false,
      now: NOW,
    });
    // ~1 km apart; two decimal places, because a card renders "1.01 km" and a
    // full-precision float would be twelve digits of noise per result.
    expect(near.distanceKm).toBeGreaterThan(0.5);
    expect(near.distanceKm).toBeLessThan(2);
    expect(String(near.distanceKm).split('.')[1]?.length ?? 0).toBeLessThanOrEqual(2);
  });

  it('labels a pinned result and nothing else', () => {
    // `SRCH-5`: "clear labeling".
    expect(toResultCard(hit({}), { point: null, sponsored: true, now: NOW }).sponsored).toBe(true);
    expect(toResultCard(hit({}), { point: null, sponsored: false, now: NOW }).sponsored).toBe(
      false,
    );
  });

  it('zips the three parallel category arrays and truncates a ragged set', () => {
    // Three arrays rather than an array of objects, because a nested field is
    // what the latter would have to be for its filters to work per element —
    // and every filter is on the ids alone.
    const card = toResultCard(
      hit({ categoryIds: ['c1', 'c2'], categorySlugs: ['a'], categoryLabels: ['A', 'B'] }),
      { point: null, sponsored: false, now: NOW },
    );
    expect(card.categories).toEqual([{ id: 'c1', slug: 'a', label: 'A' }]);
  });

  it('collects the highlighted fragments across every field', () => {
    const card = toResultCard(
      hit({}, { name: ['Blue [Bottle]'], description: ['great [coffee]'] }),
      { point: null, sponsored: false, now: NOW },
    );
    expect(card.snippet).toEqual(['Blue [Bottle]', 'great [coffee]']);
  });

  it('narrows a price level the index no longer agrees with', () => {
    // The value comes out of a search index rather than out of the column that
    // has the CHECK constraint, so a stale document must not put a `7` into a
    // response three clients believe is one of four values.
    const card = toResultCard(hit({ priceLevel: 7 }), {
      point: null,
      sponsored: false,
      now: NOW,
    });
    expect(card.business?.priceLevel).toBeNull();
  });

  it('carries the product block on a product and no business block', () => {
    const card = toResultCard(
      hit({
        entityType: 'product',
        businessId: 'b1',
        businessName: 'Blue Bottle',
        priceMinor: 1999,
        currency: 'GBP',
        stockStatus: 'in_stock',
        featured: true,
      }),
      { point: null, sponsored: false, now: NOW },
    );

    expect(card.product).toMatchObject({ priceMinor: 1999, currency: 'GBP', featured: true });
    expect(card.business).toBeUndefined();
  });
});
