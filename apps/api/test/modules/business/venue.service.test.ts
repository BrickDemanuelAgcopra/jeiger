/**
 * `BIZ-4`, and P19's fourth acceptance criterion: **venue search respects
 * category eligibility**.
 *
 * The rule feature map §7 states — "Venue eligibility per category" — is
 * enforced at two ends, and the point of this file is that they are genuinely
 * different questions with a shared answer:
 *
 * - **Writing the capability** is `@Requires('venue.book')` on the route, which
 *   runs the whole PDD §6 pipeline against `request.categoryIds`. That is
 *   asserted through `isEligibleVenue`, which asks the same registry the
 *   pipeline's step 3 asks.
 * - **Reading the search** has to filter, because a listing can be flagged
 *   venue-capable *before* an administrator writes the rule that excludes it.
 *   A search that only checked the flag would keep offering a dentist as a
 *   venue for as long as the flag stayed set.
 *
 * Nothing in this module knows what a dentist is: the fake registry stands in
 * for `CategoryEligibilityHook`, which is what a real `category_feature_eligibility`
 * row drives. What is asserted is that the answer is *asked for* and *obeyed*.
 */

import { describe, expect, it } from 'vitest';

import { BusinessBadgeService } from '../../../src/modules/business/badges/business-badge.service.js';
import { BusinessEvents } from '../../../src/modules/business/business.events.js';
import { HoursService } from '../../../src/modules/business/hours/hours.service.js';
import { BusinessService } from '../../../src/modules/business/listing/business.service.js';
import { VenueService } from '../../../src/modules/business/venue/venue.service.js';
import {
  BUSINESS,
  DENTIST,
  FakeAttributeService,
  FakeAudit,
  FakeBusinessStore,
  FakeCategoryService,
  FakeEventBus,
  FakeLocationService,
  FakeModeRegistry,
  FakeVenueIndex,
  FakeVenueOccupancy,
  OTHER_BUSINESS,
  OWNER,
  RESTAURANT,
  businessRow,
  fakeConfig,
  fakeDataSource,
} from './support/fakes.js';

function build(ineligible: string[] = [], configOverrides: Record<string, unknown> = {}) {
  const store = new FakeBusinessStore();
  const bus = new FakeEventBus();
  const modes = new FakeModeRegistry(new Set(ineligible));
  const config = fakeConfig(configOverrides);
  const events = new BusinessEvents(bus as never);

  const businesses = new BusinessService(
    fakeDataSource(),
    store as never,
    config,
    new FakeCategoryService() as never,
    new FakeAttributeService() as never,
    new FakeLocationService() as never,
    new FakeAudit() as never,
    events,
  );

  const audit = new FakeAudit();
  const hours = new HoursService(
    fakeDataSource(),
    store as never,
    new FakeLocationService() as never,
    new FakeAudit() as never,
    events,
  );
  const index = new FakeVenueIndex(store);
  const occupancy = new FakeVenueOccupancy();
  const venues = new VenueService(
    fakeDataSource(),
    store as never,
    businesses as never,
    modes as never,
    new BusinessBadgeService(config),
    config,
    events,
    audit as never,
    hours,
    index,
    occupancy,
  );

  return { store, bus, modes, businesses, venues, audit, index, occupancy };
}

/** Two venue-capable listings, one a restaurant and one a dentist. */
function seedTwoVenues(store: FakeBusinessStore): void {
  store.venueRows = [
    {
      id: BUSINESS,
      slug: 'the-old-hall',
      name: 'The Old Hall',
      coordinates: { latitude: 51.5, longitude: -0.08 },
      distanceM: 120,
      venueCapacity: 80,
      venuePricing: null,
      priceLevel: 2,
      createdAt: new Date('2026-01-01T00:00:00Z'),
      claimedAt: null,
      verifiedAt: null,
      licenseVerifiedAt: null,
      categoryIds: [RESTAURANT],
    },
    {
      id: OTHER_BUSINESS,
      slug: 'bright-smile-dental',
      name: 'Bright Smile Dental',
      coordinates: { latitude: 51.51, longitude: -0.081 },
      distanceM: 300,
      venueCapacity: 20,
      venuePricing: null,
      priceLevel: null,
      createdAt: new Date('2026-01-01T00:00:00Z'),
      claimedAt: null,
      verifiedAt: null,
      licenseVerifiedAt: null,
      categoryIds: [DENTIST],
    },
  ];
}

describe('venue search respects category eligibility', () => {
  it('returns both when no rule excludes either', async () => {
    const { venues, store } = build();
    seedTwoVenues(store);

    const result = await venues.search({});
    expect(result.items.map((item) => item.id)).toEqual([BUSINESS, OTHER_BUSINESS]);
  });

  it('drops the listing whose category may not be a venue', async () => {
    // The criterion. A dentist flagged venue-capable is absent from the
    // results, not merely unbookable — an event form must not offer it at all.
    const { venues, store } = build([DENTIST]);
    seedTwoVenues(store);

    const result = await venues.search({});
    expect(result.items.map((item) => item.id)).toEqual([BUSINESS]);
  });

  it('asks the registry, not the taxonomy tables', async () => {
    // The seam matters: `TaxonomyModule` deliberately does not export
    // `CategoryEligibilityService`, so the only sanctioned way to ask is PDD §6
    // step 3's registry — and the question has to be `venue.book`.
    const { venues, store, modes } = build([DENTIST]);
    seedTwoVenues(store);

    await venues.search({});
    expect(modes.asked.length).toBeGreaterThan(0);
    for (const question of modes.asked) {
      expect(question.featureKey).toBe('venue.book');
    }
  });

  it('asks once per distinct category set, not once per row', async () => {
    const { venues, store, modes } = build();
    seedTwoVenues(store);
    // A third restaurant: three rows, two distinct category sets.
    store.venueRows = [
      ...store.venueRows,
      { ...store.venueRows[0], id: 'third', slug: 'third', name: 'Third' },
    ];

    await venues.search({});
    expect(modes.asked).toHaveLength(2);
  });

  it('excludes a listing with no categories at all', async () => {
    // An unfiled listing cannot answer "what kind of business is this", and PDD
    // §6 step 3 treats a dimension it cannot answer as a denial.
    const { venues, store } = build();
    seedTwoVenues(store);
    store.venueRows = [{ ...store.venueRows[0], categoryIds: [] }];

    const result = await venues.search({});
    expect(result.items).toHaveLength(0);
  });

  it('reports hasMore against the eligible rows, not the fetched ones', async () => {
    const { venues, store } = build([DENTIST]);
    seedTwoVenues(store);
    // Two eligible restaurants and one ineligible dentist, asked one at a time.
    store.venueRows = [
      store.venueRows[0] as never,
      { ...store.venueRows[0], id: 'second', slug: 'second', name: 'Second' } as never,
      store.venueRows[1] as never,
    ];

    const page = await venues.search({ limit: 1 });
    expect(page.items).toHaveLength(1);
    expect(page.hasMore).toBe(true);
  });

  it('carries the derived badges on each result', async () => {
    const { venues, store } = build();
    seedTwoVenues(store);
    store.venueRows = [{ ...store.venueRows[0], claimedAt: new Date('2026-02-01T00:00:00Z') }];

    const result = await venues.search({});
    expect(result.items[0]?.badges).toContain('claimed');
  });
});

describe('venue search via business_index (P44)', () => {
  it('asks the index and hydrates exactly its ids, in its order', async () => {
    const { venues, store, index } = build();
    seedTwoVenues(store);
    index.answer = [OTHER_BUSINESS, BUSINESS];

    const result = await venues.search({ q: 'hall', minCapacity: 10 });

    expect(index.asked[0]).toMatchObject({ text: 'hall', minCapacity: 10 });
    expect(store.venueQueries.at(-1)?.ids).toEqual([OTHER_BUSINESS, BUSINESS]);
    expect(result.items.map((item) => item.id)).toEqual([OTHER_BUSINESS, BUSINESS]);
  });

  it('drops an index hit whose row is no longer a published venue', async () => {
    // A document one CDC delivery behind its row must not resurrect a listing.
    const { venues, store, index } = build();
    seedTwoVenues(store);
    index.answer = [BUSINESS, 'unpublished-a-moment-ago'];

    const result = await venues.search({});
    expect(result.items.map((item) => item.id)).toEqual([BUSINESS]);
  });

  it('still applies category eligibility to index hits', async () => {
    const { venues, store } = build([DENTIST]);
    seedTwoVenues(store);

    const result = await venues.search({});
    expect(result.items.map((item) => item.id)).toEqual([BUSINESS]);
  });

  it('falls back to PostgreSQL when the index cannot answer', async () => {
    const { venues, store, index } = build();
    seedTwoVenues(store);
    index.unreachable = true;

    const result = await venues.search({ q: 'hall' });

    expect(store.venueQueries.at(-1)).toMatchObject({ text: 'hall' });
    expect(store.venueQueries.at(-1)?.ids).toBeUndefined();
    expect(result.items).toHaveLength(2);
  });

  it('returns nothing, without touching PostgreSQL, when the index matches nothing', async () => {
    const { venues, store, index } = build();
    seedTwoVenues(store);
    index.answer = [];

    expect((await venues.search({})).items).toEqual([]);
    expect(store.venueQueries).toHaveLength(0);
  });
});

describe('the availability hint (P44)', () => {
  const NOW = new Date('2026-09-20T12:00:00Z');

  function withAvailability(store: FakeBusinessStore): void {
    seedTwoVenues(store);
    store.venueRows = [
      {
        ...store.venueRows[0],
        timezone: 'Europe/London',
        locationId: null,
        venueAvailability: {
          weekly: { '5': [{ opens: '18:00', closes: '23:00' }] },
          blackoutDates: [],
          maxAdvanceDays: null,
          minNoticeHours: null,
        },
      },
    ];
  }

  it('is null on every result when the query names no slot', async () => {
    const { venues, store } = build();
    withAvailability(store);

    const result = await venues.search({}, {}, NOW);
    expect(result.items[0]?.availability).toBeNull();
  });

  it('evaluates the slot against declared windows and accepted bookings', async () => {
    const { venues, store, occupancy } = build();
    withAvailability(store);
    occupancy.blocked.set(BUSINESS, 70);

    // Friday 2 October 2026, 19:00–21:00 London (UTC+1).
    const fits = await venues.search(
      { startsAt: '2026-10-02T18:00:00Z', durationMin: 120, partySize: 10 },
      {},
      NOW,
    );
    expect(fits.items[0]?.availability).toEqual({ status: 'available', remainingCapacity: 10 });

    const full = await venues.search(
      { startsAt: '2026-10-02T18:00:00Z', durationMin: 120, partySize: 11 },
      {},
      NOW,
    );
    expect(full.items[0]?.availability?.status).toBe('over_capacity');

    const thursday = await venues.search(
      { startsAt: '2026-10-01T18:00:00Z', durationMin: 120 },
      {},
      NOW,
    );
    expect(thursday.items[0]?.availability?.status).toBe('outside_availability');
  });

  it('never filters: a venue outside its windows is still a result', async () => {
    const { venues, store } = build();
    withAvailability(store);

    const result = await venues.search({ startsAt: '2026-10-01T03:00:00Z' }, {}, NOW);
    expect(result.items).toHaveLength(1);
  });

  it('reports remaining capacity as unknown when occupancy cannot be read', async () => {
    const { venues, store, occupancy } = build();
    withAvailability(store);
    occupancy.failing = true;

    const result = await venues.search(
      { startsAt: '2026-10-02T18:00:00Z', durationMin: 60 },
      {},
      NOW,
    );
    expect(result.items[0]?.availability).toEqual({
      status: 'available',
      remainingCapacity: null,
    });
  });
});

describe('bookingProfile (P44)', () => {
  it('carries the capacity, the name and whether the listing is bookable', async () => {
    const { venues, store } = build();
    store.put(
      businessRow({ id: BUSINESS, name: 'The Old Hall', venueCapable: true, venueCapacity: 40 }),
    );
    store.categories.set(BUSINESS, [
      { businessId: BUSINESS, categoryId: RESTAURANT, isPrimary: true } as never,
    ]);

    expect(await venues.bookingProfile(BUSINESS)).toMatchObject({
      id: BUSINESS,
      name: 'The Old Hall',
      bookable: true,
      capacity: 40,
    });
    expect(await venues.bookingProfile('missing')).toBeUndefined();
  });
});

describe('pricingOf (P45 · CS-3)', () => {
  const pricing = { currency: 'EUR', flat: 5_000, perPerson: 2_500 };

  it('answers the price list of a bookable venue', async () => {
    const { venues, store } = build();
    store.put(
      businessRow({ id: BUSINESS, venueCapable: true, venueCapacity: 40, venuePricing: pricing }),
    );
    store.categories.set(BUSINESS, [
      { businessId: BUSINESS, categoryId: RESTAURANT, isPrimary: true } as never,
    ]);

    expect(await venues.pricingOf(BUSINESS)).toEqual(pricing);
  });

  it('answers null for no price list, an ineligible venue, and an unknown listing', async () => {
    const { venues, store } = build([DENTIST]);
    store.put(businessRow({ id: BUSINESS, venueCapable: true, venueCapacity: 40 }));
    store.categories.set(BUSINESS, [
      { businessId: BUSINESS, categoryId: RESTAURANT, isPrimary: true } as never,
    ]);
    expect(await venues.pricingOf(BUSINESS)).toBeNull();

    store.put(
      businessRow({ id: BUSINESS, venueCapable: true, venueCapacity: 40, venuePricing: pricing }),
    );
    store.categories.set(BUSINESS, [
      { businessId: BUSINESS, categoryId: DENTIST, isPrimary: true } as never,
    ]);
    expect(await venues.pricingOf(BUSINESS)).toBeNull();
    expect(await venues.pricingOf('missing')).toBeNull();
  });
});

describe('isEligibleVenue', () => {
  it('is true for a published, venue-capable, eligible listing', async () => {
    const { venues, store } = build();
    store.put(businessRow({ id: BUSINESS, venueCapable: true, venueCapacity: 40 }));
    store.categories.set(BUSINESS, [
      { businessId: BUSINESS, categoryId: RESTAURANT, isPrimary: true } as never,
    ]);

    expect(await venues.isEligibleVenue(BUSINESS)).toBe(true);
  });

  it('is false once a rule excludes the category, flag or no flag', async () => {
    const { venues, store } = build([DENTIST]);
    store.put(businessRow({ id: BUSINESS, venueCapable: true, venueCapacity: 40 }));
    store.categories.set(BUSINESS, [
      { businessId: BUSINESS, categoryId: DENTIST, isPrimary: true } as never,
    ]);

    expect(await venues.isEligibleVenue(BUSINESS)).toBe(false);
  });

  it('is false for a listing that is not published', async () => {
    const { venues, store } = build();
    store.put(
      businessRow({ id: BUSINESS, status: 'draft', venueCapable: true, venueCapacity: 40 }),
    );
    store.categories.set(BUSINESS, [
      { businessId: BUSINESS, categoryId: RESTAURANT, isPrimary: true } as never,
    ]);

    expect(await venues.isEligibleVenue(BUSINESS)).toBe(false);
  });

  it('is false for a listing nobody marked venue-capable', async () => {
    const { venues, store } = build();
    store.put(businessRow({ id: BUSINESS, venueCapable: false }));
    expect(await venues.isEligibleVenue(BUSINESS)).toBe(false);
  });
});

describe('the venue block', () => {
  it('requires a capacity when the capability is on', async () => {
    const { venues, store } = build();
    store.put(businessRow({ id: BUSINESS }));

    await expect(
      venues.setCapability(BUSINESS, { venueCapable: true } as never, OWNER),
    ).rejects.toMatchObject({ reason: 'invalid' });
  });

  it('refuses a capacity above business.venue_capacity_max', async () => {
    const { venues, store } = build([], { 'business.venue_capacity_max': 100 });
    store.put(businessRow({ id: BUSINESS }));

    await expect(
      venues.setCapability(BUSINESS, { venueCapable: true, venueCapacity: 500 }, OWNER),
    ).rejects.toMatchObject({ reason: 'too_large' });
  });

  it('clears the pricing and availability when the capability is turned off', async () => {
    // A stale price list that reappears the next time somebody ticks the box is
    // the failure this prevents.
    const { venues, store } = build();
    store.put(
      businessRow({
        id: BUSINESS,
        venueCapable: true,
        venueCapacity: 40,
        venuePricing: { currency: 'GBP', flat: 25_000 } as never,
      }),
    );

    const updated = await venues.setCapability(BUSINESS, { venueCapable: false }, OWNER);
    expect(updated.venueCapable).toBe(false);
    expect(updated.venueCapacity).toBeNull();
    expect(updated.venuePricing).toBeNull();
    expect(updated.venueAvailability).toBeNull();
  });

  it('publishes business.updated with change: venue', async () => {
    const { venues, store, bus } = build();
    store.put(businessRow({ id: BUSINESS }));

    await venues.setCapability(BUSINESS, { venueCapable: true, venueCapacity: 40 }, OWNER);
    expect(bus.published).toContainEqual({
      name: 'business.updated',
      payload: { businessId: BUSINESS, change: 'venue' },
    });
  });

  it('does not check eligibility itself — that is the route’s @Requires', async () => {
    // A service that also checked would be a second opinion about
    // authorisation, which is how the two come to disagree. The dentist's write
    // succeeds here and is refused by the guard in the real router.
    const { venues, store, modes } = build([DENTIST]);
    store.put(businessRow({ id: BUSINESS }));
    store.categories.set(BUSINESS, [
      { businessId: BUSINESS, categoryId: DENTIST, isPrimary: true } as never,
    ]);

    await venues.setCapability(BUSINESS, { venueCapable: true, venueCapacity: 40 }, OWNER);
    expect(modes.asked).toHaveLength(0);
  });
});

/**
 * `BIZ-4` is the flag a venue search resolves on, so "why did we stop appearing
 * in event forms?" is a question somebody asks — and the activity log is what
 * answers it (`TASK-033`).
 */
describe('the venue activity trail', () => {
  it('records who ticked the box and what it moved from', async () => {
    const { venues, store, audit } = build();
    store.put(businessRow({ id: RESTAURANT, status: 'published', venueCapable: false }));

    await venues.setCapability(
      RESTAURANT,
      { venueCapable: true, venueCapacity: 40 } as never,
      OWNER,
    );

    expect(audit.records).toContainEqual({
      action: 'business.venue.set',
      entityId: RESTAURANT,
      before: { venueCapable: false, venueCapacity: null },
      after: { venueCapable: true, venueCapacity: 40 },
    });
  });

  it('records the reverse too — coming out of the pool is the surprising one', async () => {
    const { venues, store, audit } = build();
    store.put(
      businessRow({
        id: RESTAURANT,
        status: 'published',
        venueCapable: true,
        venueCapacity: 40,
      }),
    );

    await venues.setCapability(RESTAURANT, { venueCapable: false } as never, OWNER);

    const record = audit.records.find((entry) => entry.action === 'business.venue.set');
    expect(record?.after).toEqual({ venueCapable: false, venueCapacity: null });
  });
});
