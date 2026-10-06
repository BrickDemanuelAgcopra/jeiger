/**
 * The listing page's three pieces of logic (`BIZ-5`, `BIZ-6`, feature map §7,
 * §9).
 *
 * The *policy* — which of `BIZ-5`'s fourteen buttons renders — is
 * `resolveBusinessActions` in `@jeiger/contracts` and is tested there. What is
 * tested here is this app's half: gathering the inputs, formatting the open
 * state in the **listing's** timezone rather than the viewer's, and turning an
 * address or a pin into somewhere to send somebody.
 *
 * `server-only` is stubbed by `vitest.config.ts`'s alias, which is what lets a
 * `lib/server` module be exercised in a test runner at all.
 */

import { describe, expect, it } from 'vitest';

import {
  businessActions,
  declaredAttributeKeys,
  directionsHref,
  formatAddress,
  openStateLabel,
  type ApiBusiness,
} from '@/lib/server/business';

const RESERVATIONS = 'aaaaaaaa-0000-4000-8000-000000000001';
const DELIVERY = 'aaaaaaaa-0000-4000-8000-000000000002';

const KEYS_BY_ID: ReadonlyMap<string, string> = new Map([
  [RESERVATIONS, 'reservations'],
  [DELIVERY, 'delivery'],
]);

function listing(overrides: Partial<ApiBusiness> = {}): ApiBusiness {
  return {
    id: 'bbbbbbbb-0000-4000-8000-000000000001',
    slug: 'koya-izakaya',
    // P82b · §25 row 1. A listing with no upgrades: the shape every page reads,
    // and the state the API sends whenever the owner's plan does not carry
    // `branding`.
    upgrades: { branding: false, highlights: false, verifiedLicense: false, portfolio: false },
    logoMediaId: null,
    cta: null,
    slideshowMediaIds: [],
    name: 'Kōya Izakaya',
    description: null,
    specialties: [],
    history: null,
    address: null,
    coordinates: null,
    locationId: null,
    phone: null,
    website: null,
    priceLevel: null,
    yearsInBusiness: null,
    categoryIds: [],
    primaryCategoryId: null,
    attributes: [],
    highlights: [],
    venueCapable: false,
    venueCapacity: null,
    venueBookable: false,
    status: 'published',
    claimedAt: null,
    verifiedAt: null,
    licenseVerifiedAt: null,
    badges: [],
    certifiedPrograms: [],
    region: null,
    openState: null,
    timezone: null,
    // `AI-1`/P84b. `null` on every listing until an operator turns
    // `ai_business_digest` on and a nightly job has run.
    digest: null,
    createdAt: '2026-01-01T00:00:00.000Z',
    updatedAt: '2026-01-01T00:00:00.000Z',
    ...overrides,
  };
}

describe('declaredAttributeKeys', () => {
  it('maps ids to the keys the action row asks about', () => {
    const keys = declaredAttributeKeys(
      { attributes: [{ attributeId: RESERVATIONS, value: true }] },
      KEYS_BY_ID,
    );

    expect(keys).toEqual(['reservations']);
  });

  it('treats an explicit false as "no", not as a declaration', () => {
    // "No, we do not take reservations" must not produce a Reserve button. A
    // row is not a declaration; a truthy value is.
    const keys = declaredAttributeKeys(
      { attributes: [{ attributeId: RESERVATIONS, value: false }] },
      KEYS_BY_ID,
    );

    expect(keys).toEqual([]);
  });

  it('treats an empty string, a zero and an empty list as "no"', () => {
    const keys = declaredAttributeKeys(
      {
        attributes: [
          { attributeId: RESERVATIONS, value: '' },
          { attributeId: DELIVERY, value: 0 },
        ],
      },
      KEYS_BY_ID,
    );

    expect(keys).toEqual([]);
  });

  it('treats a non-empty selection as "yes"', () => {
    const keys = declaredAttributeKeys(
      { attributes: [{ attributeId: DELIVERY, value: ['bike', 'car'] }] },
      KEYS_BY_ID,
    );

    expect(keys).toEqual(['delivery']);
  });

  it('drops an attribute the catalogue does not know — which is every one today', () => {
    // `TAX-3` seeds no attributes, so an empty catalogue is the shipped state
    // and it must not throw or produce a uuid as a key.
    const keys = declaredAttributeKeys(
      { attributes: [{ attributeId: RESERVATIONS, value: true }] },
      new Map(),
    );

    expect(keys).toEqual([]);
  });
});

describe('businessActions', () => {
  it('derives the three listing preconditions from the columns', () => {
    const outcomes = businessActions({
      listing: listing({ phone: '+44 20 7946 0000', website: 'https://example.test' }),
      attributeKeys: [],
      flags: {},
      features: {},
      signedIn: true,
      orderable: false,
    });

    expect(outcomes.call).toBe('allow');
    expect(outcomes.website).toBe('allow');
    expect(outcomes.directions).toBe('hide');
  });

  it('counts an address alone as somewhere to send people', () => {
    // Either is enough: coordinates give a pin, an address gives a maps query.
    const outcomes = businessActions({
      listing: listing({ address: { city: 'London' } }),
      attributeKeys: [],
      flags: {},
      features: {},
      signedIn: true,
      orderable: false,
    });

    expect(outcomes.directions).toBe('allow');
  });

  it('offers Create Event here only on a bookable venue (P44)', () => {
    const features = { 'event.create.meetup': 'allow' } as const;
    const plain = businessActions({
      listing: listing(),
      attributeKeys: [],
      flags: {},
      features,
      signedIn: true,
      orderable: false,
    });
    const venue = businessActions({
      listing: listing({ venueCapable: true, venueBookable: true }),
      attributeKeys: [],
      flags: {},
      features,
      signedIn: true,
      orderable: false,
    });

    expect(plain.create_event).toBe('hide');
    expect(venue.create_event).toBe('allow');
  });

  it('treats an empty-string phone number as no phone number', () => {
    const outcomes = businessActions({
      listing: listing({ phone: '' }),
      attributeKeys: [],
      flags: {},
      features: {},
      signedIn: true,
      orderable: false,
    });

    expect(outcomes.call).toBe('hide');
  });

  it('keys Order on the ordering links, not the delivery attribute (P98c, q887)', () => {
    const base = {
      listing: listing(),
      attributeKeys: ['delivery'],
      flags: {},
      features: {},
      signedIn: false,
    };

    expect(businessActions({ ...base, orderable: false }).order).toBe('hide');
    // No account: a guest orders from the restaurant's provider signed in or not.
    expect(businessActions({ ...base, orderable: true }).order).toBe('allow');
  });
});

describe('openStateLabel', () => {
  it('formats the closing time in the listing’s zone, not the reader’s', () => {
    // 14:00 UTC is 23:00 in Tokyo. A bar in Tokyo closes at 23:00 Tokyo time
    // whoever is reading, and printing 14:00 would be wrong in a way that looks
    // right.
    const label = openStateLabel(
      { state: 'open', closesAt: '2026-09-11T14:00:00.000Z' },
      'Asia/Tokyo',
      'en-GB',
    );

    expect(label).toBe('23:00');
  });

  it('uses the opening time when the listing is closed', () => {
    const label = openStateLabel(
      { state: 'closed', opensAt: '2026-09-11T08:00:00.000Z', closesAt: null },
      'Europe/London',
      'en-GB',
    );

    expect(label).toBe('09:00');
  });

  it('answers nothing when there is no state, no instant, or an unparseable one', () => {
    expect(openStateLabel(null, 'Europe/London', 'en-GB')).toBeUndefined();
    expect(
      openStateLabel({ state: 'open', closesAt: null }, 'Europe/London', 'en-GB'),
    ).toBeUndefined();
    expect(
      openStateLabel({ state: 'open', closesAt: 'soon' }, 'Europe/London', 'en-GB'),
    ).toBeUndefined();
  });

  it('falls back to UTC for a zone Intl does not know, rather than throwing', () => {
    // An unknown zone makes `Intl.DateTimeFormat` throw — during a server
    // render, on one listing, in production.
    expect(
      openStateLabel(
        { state: 'open', closesAt: '2026-09-11T14:00:00.000Z' },
        'Mars/Olympus',
        'en-GB',
      ),
    ).toBe('14:00');
  });

  it('falls back to UTC when the listing names no zone at all', () => {
    expect(
      openStateLabel({ state: 'open', closesAt: '2026-09-11T14:00:00.000Z' }, null, 'en-GB'),
    ).toBe('14:00');
  });
});

describe('formatAddress', () => {
  it('joins only the parts the listing carries', () => {
    expect(
      formatAddress({ line1: '12 Bramble Way', line2: null, city: 'London', postalCode: 'E1 6AN' }),
    ).toBe('12 Bramble Way, London, E1 6AN');
  });

  it('answers nothing for an absent or empty address', () => {
    expect(formatAddress(null)).toBeUndefined();
    expect(formatAddress({ line1: '  ', city: null })).toBeUndefined();
  });
});

describe('directionsHref', () => {
  it('uses the pin when there is one, and names no map vendor', () => {
    // `geo:` is the platform-neutral scheme every mobile OS registers — the
    // same position `geo.geocoder_provider` takes by shipping `none`.
    const href = directionsHref(listing({ coordinates: { latitude: 51.5, longitude: -0.12 } }));

    expect(href).toBe('geo:51.5,-0.12?q=K%C5%8Dya%20Izakaya');
  });

  it('falls back to an address query when there is no pin', () => {
    const href = directionsHref(listing({ address: { line1: '12 Bramble Way', city: 'London' } }));

    expect(href).toBe('geo:0,0?q=12%20Bramble%20Way%2C%20London');
  });

  it('answers nothing when the listing has neither', () => {
    expect(directionsHref(listing())).toBeUndefined();
  });
});
