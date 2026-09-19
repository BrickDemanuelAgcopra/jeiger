/**
 * A result card built from a document the index no longer agrees with.
 *
 * The presenter reads out of a search index, not out of the columns that carry
 * the CHECK constraints: a document written by an older build, or by a source
 * with a bug, can hold a number where a string belongs, a ragged range, or no
 * field at all. Each of those must degrade to an empty or null field on the
 * card — never to a value three clients believe is impossible — and each entity
 * kind must carry its own block and only its own.
 */

import { describe, expect, it } from 'vitest';

import type { SearchHit } from '../../../src/modules/search/index/search-index.service.js';
import {
  openStateOf,
  toResultCard,
} from '../../../src/modules/search/query/result-card.presenter.js';

const NOW = new Date('2026-09-10T12:00:00.000Z');
const CONTEXT = { point: null, sponsored: false, now: NOW } as const;

function hit(source: Record<string, unknown>, id = 'hit-id'): SearchHit {
  return { id, index: 'test_index', score: 1, sort: [1, id], source, highlight: {} };
}

describe('a document with the wrong shapes in it', () => {
  it('falls back to the hit id and empty strings rather than printing a non-string', () => {
    const card = toResultCard(
      hit({ entityType: 'business', id: 42, slug: null, name: 7, description: 3 }),
      CONTEXT,
    );

    expect(card).toMatchObject({
      id: 'hit-id',
      slug: '',
      name: '',
      description: null,
      rating: null,
      reviewCount: 0,
      locationId: null,
      coordinates: null,
      tags: [],
      badges: [],
      imageIds: [],
    });
  });

  it('drops non-strings out of the string lists and non-finite numbers out of the figures', () => {
    const card = toResultCard(
      hit({
        entityType: 'business',
        tags: ['quiet', 3, null, 'wifi'],
        rating: Number.NaN,
        reviewCount: Number.POSITIVE_INFINITY,
        venueCapacity: '40',
      }),
      CONTEXT,
    );

    expect(card.tags).toEqual(['quiet', 'wifi']);
    expect(card.rating).toBeNull();
    expect(card.reviewCount).toBe(0);
    expect(card.business?.venueCapacity).toBeNull();
  });

  it('reports no coordinates, and no distance, for a half point', () => {
    const card = toResultCard(hit({ entityType: 'business', location: { lat: 51.5 } }), {
      ...CONTEXT,
      point: { lat: 51.5, lon: -0.1 },
    });

    expect(card.coordinates).toBeNull();
    expect(card.distanceKm).toBeNull();
  });

  it('treats a truthy-but-not-true flag as false', () => {
    const card = toResultCard(
      hit({ entityType: 'business', venueCapable: 'yes', claimed: 1, verified: 'true' }),
      CONTEXT,
    );

    expect(card.business).toMatchObject({ venueCapable: false, claimed: false, verified: false });
  });
});

describe('the block each kind carries', () => {
  it('gives a product with missing fields empty strings, not undefined', () => {
    const card = toResultCard(hit({ entityType: 'product', featured: 'yes' }), CONTEXT);

    expect(card.product).toEqual({
      businessId: '',
      businessName: '',
      priceMinor: null,
      currency: '',
      stockStatus: '',
      featured: false,
    });
    expect(card.business).toBeUndefined();
  });

  it('carries the event block, narrowing a format no build ever wrote', () => {
    const card = toResultCard(
      hit({
        entityType: 'event',
        startsAt: '2026-09-12T18:00:00Z',
        endsAt: '2026-09-12T20:00:00Z',
        format: 'in_person',
        groupId: 'g1',
      }),
      CONTEXT,
    );

    expect(card.event).toEqual({
      startsAt: '2026-09-12T18:00:00Z',
      endsAt: '2026-09-12T20:00:00Z',
      format: 'in_person',
      groupId: 'g1',
    });
    expect(card.business).toBeUndefined();
    expect(card.product).toBeUndefined();
    expect(card.group).toBeUndefined();

    const odd = toResultCard(hit({ entityType: 'event', format: 'hologram' }), CONTEXT);
    expect(odd.event).toEqual({ startsAt: null, endsAt: null, format: null, groupId: null });

    const numeric = toResultCard(hit({ entityType: 'event', format: 3 }), CONTEXT);
    expect(numeric.event?.format).toBeNull();
  });

  it('carries the group block with a zero member count when the index has none', () => {
    const card = toResultCard(
      hit({ entityType: 'group', memberCount: 12, privacy: 'public' }),
      CONTEXT,
    );
    expect(card.group).toEqual({ memberCount: 12, privacy: 'public' });
    expect(card.event).toBeUndefined();

    const bare = toResultCard(hit({ entityType: 'group' }), CONTEXT);
    expect(bare.group).toEqual({ memberCount: 0, privacy: '' });
  });
});

describe('open state over ragged ranges', () => {
  it('ignores range entries that are not a {gte, lt} pair of strings', () => {
    const state = openStateOf(
      {
        openWindows: [
          null,
          'open',
          { gte: 5, lt: '2026-09-10T17:00:00Z' },
          { gte: '2026-09-10T08:00:00Z' },
          { gte: '2026-09-10T08:00:00Z', lt: '2026-09-10T17:00:00Z' },
        ],
      },
      NOW,
    );

    expect(state).toEqual({ state: 'open', closesAt: '2026-09-10T17:00:00Z', opensAt: null });
  });

  it('is null when every range is malformed, because that is no hours at all', () => {
    expect(openStateOf({ openWindows: [{ gte: 1, lt: 2 }], temporaryClosures: 'x' }, NOW)).toBe(
      null,
    );
  });

  it('is closed with no reopening when only a past closure is known', () => {
    const state = openStateOf(
      { temporaryClosures: [{ gte: '2026-08-01T00:00:00Z', lt: '2026-08-02T00:00:00Z' }] },
      NOW,
    );

    expect(state).toEqual({ state: 'closed', closesAt: null, opensAt: null });
  });
});
