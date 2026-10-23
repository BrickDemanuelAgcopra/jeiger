/**
 * `BIZ-6`'s result card, assembled from the one wire shape five entity types
 * share.
 *
 * `SearchResultCardSchema` is deliberately not a discriminated union — "a
 * business, a product, a group and an event all carry a name, categories,
 * media, a rating and a distance" — so the only place this app reads its four
 * optional blocks is `toBusinessSummary`. These are the decisions it makes.
 */

import { describe, expect, it } from 'vitest';
import type { SearchEntityType } from '@jeiger/contracts';

import { mappable, resultHref, toBusinessSummary, type SearchResultView } from '@/lib/search-view';

const OPTIONS = {
  formatDistance: (km: number) => `${km} km`,
  typeLabel: (type: SearchEntityType) => type,
};

function result(overrides: Partial<SearchResultView> = {}): SearchResultView {
  return {
    entityType: 'business',
    id: 'cccccccc-0000-4000-8000-000000000001',
    slug: 'koya-izakaya',
    name: 'Kōya Izakaya',
    description: null,
    snippet: [],
    categories: [],
    tags: [],
    badges: [],
    highlights: [],
    rating: null,
    reviewCount: 0,
    imageIds: [],
    coordinates: null,
    locationId: null,
    distanceKm: null,
    sponsored: false,
    ...overrides,
  };
}

describe('the category line', () => {
  it('is the categories when there are any', () => {
    const summary = toBusinessSummary(
      result({
        categories: [
          { id: '1', slug: 'izakaya', label: 'Izakaya' },
          { id: '2', slug: 'bar', label: 'Bar' },
        ],
      }),
      OPTIONS,
    );

    expect(summary.category).toBe('Izakaya · Bar');
  });

  it('falls back to the entity type rather than being blank', () => {
    expect(toBusinessSummary(result({ entityType: 'group' }), OPTIONS).category).toBe('group');
  });

  it('names a product’s shop, which is what a mixed result list needs first', () => {
    const summary = toBusinessSummary(
      result({
        entityType: 'product',
        product: {
          businessId: 'x',
          businessName: 'Bramble & Oak',
          priceMinor: 1200,
          currency: 'GBP',
          stockStatus: 'in_stock',
          featured: false,
        },
      }),
      OPTIONS,
    );

    expect(summary.category).toContain('Bramble & Oak');
  });
});

describe('the rating', () => {
  it('passes null through rather than dropping it', () => {
    // `null` is "not enough reviews to show an aggregate", which `RatingStars`
    // renders as a state of its own. Passing `undefined` would hide the count
    // too, and the count is the honest number.
    const summary = toBusinessSummary(result({ rating: null, reviewCount: 2 }), OPTIONS);

    expect(summary.rating).toBeNull();
    expect(summary.reviewCount).toBe(2);
  });

  it('passes a real aggregate through', () => {
    const summary = toBusinessSummary(result({ rating: 4.6, reviewCount: 218 }), OPTIONS);

    expect(summary.rating).toBe(4.6);
    expect(summary.reviewCount).toBe(218);
  });
});

describe('the BIZ-6 extras', () => {
  it('carries the sponsored label, the badges and the price level', () => {
    const summary = toBusinessSummary(
      result({
        sponsored: true,
        badges: ['claimed', 'verified'],
        business: {
          priceLevel: 2,
          openState: null,
          venueCapable: true,
          venueCapacity: 24,
          claimed: true,
          verified: true,
          // P84b: §9's popular offerings, empty until a business has a digest.
          popularOfferings: [],
          certifiedPrograms: [],
        },
      }),
      OPTIONS,
    );

    expect(summary.sponsored).toBe(true);
    expect(summary.badges).toEqual(['claimed', 'verified']);
    expect(summary.priceLevel).toBe(2);
    expect(summary.venueCapable).toBe(true);
    expect(summary.capacity).toBe(24);
  });

  it('reads `certified` as each program’s own label, once per label (TASK-106o · q1101)', () => {
    const business = {
      priceLevel: null,
      openState: null,
      venueCapable: false,
      venueCapacity: null,
      claimed: true,
      verified: false,
      popularOfferings: [],
    };
    const certified = toBusinessSummary(
      result({
        badges: ['claimed', 'certified'],
        business: {
          ...business,
          certifiedPrograms: [
            { programId: '11111111-1111-4111-8111-111111111111', badgeLabel: 'Certified Plumber' },
            { programId: '22222222-2222-4222-8222-222222222222', badgeLabel: 'Certified Plumber' },
          ],
        },
      }),
      OPTIONS,
    );
    expect(certified.badges).toEqual(['claimed', 'Certified Plumber']);

    // A card without the programs keeps the word rather than dropping the badge.
    const bare = toBusinessSummary(
      result({ badges: ['certified'], business: { ...business, certifiedPrograms: [] } }),
      OPTIONS,
    );
    expect(bare.badges).toEqual(['certified']);
  });

  it('omits the sponsored flag entirely when it is false', () => {
    // `SRCH-5` is about *labelling* a paid placement. A `sponsored: false`
    // prop would be a label nobody asked for if a card ever rendered it.
    expect(toBusinessSummary(result(), OPTIONS).sponsored).toBeUndefined();
  });

  it('prefers the matched fragments to the description, and joins them', () => {
    // The fragments are not contiguous text, which is why they are joined with
    // an ellipsis rather than a space.
    const summary = toBusinessSummary(
      result({ snippet: ['charcoal grill', 'short sake list'], description: 'A tiny izakaya.' }),
      OPTIONS,
    );

    expect(summary.snippet).toBe('charcoal grill … short sake list');
  });

  it('falls back to the description when nothing was highlighted', () => {
    const summary = toBusinessSummary(result({ description: 'A tiny izakaya.' }), OPTIONS);
    expect(summary.snippet).toBe('A tiny izakaya.');
  });

  it('carries the popular offerings a digest produced, in the order they arrived', () => {
    // P84b picks them by tag from the listing's *own* products and keeps the
    // platform's name for each, so the mapping must not reword or reorder.
    const summary = toBusinessSummary(
      result({
        business: {
          priceLevel: null,
          openState: null,
          venueCapable: false,
          venueCapacity: null,
          claimed: true,
          verified: false,
          popularOfferings: ['Tonkotsu ramen', 'Gyoza'],
          certifiedPrograms: [],
        },
      }),
      OPTIONS,
    );

    expect(summary.popularOfferings).toEqual(['Tonkotsu ramen', 'Gyoza']);
  });

  it('omits the offerings entirely for a listing with no digest, and for a non-business', () => {
    // Every listing has none until an operator turns `ai_business_digest` on,
    // and the four other entity types carry no `business` block at all — an
    // empty array would make the card render an empty "Popular:" label.
    const withoutDigest = toBusinessSummary(
      result({
        business: {
          priceLevel: null,
          openState: null,
          venueCapable: false,
          venueCapacity: null,
          claimed: true,
          verified: false,
          popularOfferings: [],
          certifiedPrograms: [],
        },
      }),
      OPTIONS,
    );

    expect(withoutDigest.popularOfferings).toBeUndefined();
    expect(
      toBusinessSummary(result({ entityType: 'group' }), OPTIONS).popularOfferings,
    ).toBeUndefined();
  });

  it('formats the distance through the caller, because units are a locale decision', () => {
    expect(toBusinessSummary(result({ distanceKm: 0.8 }), OPTIONS).distance).toBe('0.8 km');
    expect(toBusinessSummary(result(), OPTIONS).distance).toBeUndefined();
  });

  it('renders the open state, with a label the caller already formatted', () => {
    const summary = toBusinessSummary(
      result({
        business: {
          priceLevel: null,
          openState: { state: 'open', closesAt: null, opensAt: null },
          venueCapable: false,
          venueCapacity: null,
          popularOfferings: [],
          certifiedPrograms: [],
          claimed: false,
          verified: false,
        },
      }),
      { ...OPTIONS, openLabel: () => 'Closes 23:00' },
    );

    expect(summary.openState).toEqual({ state: 'open', label: 'Closes 23:00' });
  });
});

describe('resultHref', () => {
  it('sends a business to its listing and a product to its own page, by id', () => {
    expect(resultHref(result())).toBe('/biz/koya-izakaya?via=search');
    // TASK-132 · `HOME-8`. A product's slug is unique only within its shop, so
    // `/biz/<product slug>` (what this asserted until then) named no listing.
    expect(resultHref(result({ entityType: 'product', slug: 'oat-cortado' }))).toBe(
      '/products/cccccccc-0000-4000-8000-000000000001?via=search',
    );
  });

  it('sends a person to their profile, which is `/u/:userId`', () => {
    expect(resultHref(result({ entityType: 'people' }))).toBe(
      '/u/cccccccc-0000-4000-8000-000000000001',
    );
  });

  it('says where a listing link was followed from (P89 traffic source)', () => {
    expect(resultHref(result({ sponsored: true }))).toBe('/biz/koya-izakaya?via=ad');
    expect(resultHref(result(), 'map')).toBe('/biz/koya-izakaya?via=map');
    // Only listings carry it: a group or an event page reports no views.
    expect(resultHref(result({ entityType: 'group' }))).not.toContain('via=');
  });

  it('has a route for every entity type the index can return', () => {
    // Total over `SearchEntityType`, so a new type is a compile error rather
    // than a link to `undefined`.
    for (const entityType of ['business', 'product', 'group', 'event', 'people'] as const) {
      expect(resultHref(result({ entityType }))).toMatch(/^\//u);
    }
  });
});

describe('an organization’s sponsored result (q987, q996)', () => {
  const UNIT = 'AbCdEfGhIjKlMnOpQrStUv';
  const creative = {
    headline: 'Fresh at Leeds',
    body: 'Open late',
    cta: 'view' as const,
    coBrand: {
      businessId: 'cccccccc-0000-4000-8000-000000000002',
      name: 'Corner Café',
      logo: { url: 'https://cdn.test/logo-thumb.webp', width: 160, height: 160 },
    },
  };

  it('carries its unit id to the listing; a business’s does not', () => {
    expect(resultHref(result({ sponsored: true, ad: { impressionId: UNIT, creative } }))).toBe(
      `/biz/koya-izakaya?via=ad&jeiger_unit=${UNIT}`,
    );
    expect(resultHref(result({ sponsored: true, ad: { impressionId: UNIT } }))).toBe(
      '/biz/koya-izakaya?via=ad',
    );
  });

  it('draws the creative in place of the snippet, with its partner worded by the caller', () => {
    const summary = toBusinessSummary(
      result({ sponsored: true, snippet: ['matched'], ad: { impressionId: UNIT, creative } }),
      { ...OPTIONS, coBrandLabel: (name) => `With ${name}` },
    );
    expect(summary.promotion).toEqual({
      headline: 'Fresh at Leeds',
      body: 'Open late',
      coBrandLabel: 'With Corner Café',
      coBrandLogoUrl: 'https://cdn.test/logo-thumb.webp',
    });
    expect(toBusinessSummary(result(), OPTIONS).promotion).toBeUndefined();
  });
});

describe('mappable', () => {
  it('keeps only the results a pin can be placed for', () => {
    const withPin = result({ id: 'pinned', coordinates: { latitude: 51.5, longitude: -0.12 } });
    const withoutPin = result({ id: 'unpinned' });

    expect(mappable([withPin, withoutPin]).map((entry) => entry.id)).toEqual(['pinned']);
  });
});
