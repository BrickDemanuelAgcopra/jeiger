/**
 * TASK-241e/f acceptance (`BIZ-9`, `BIZ-10`; PRD §12 q1348, ADR-180 §6):
 *
 * - a venue's tier is derived from its claim and verifications, reported only
 *   with `venue_tiers` on, and an unclaimed listing is then not bookable;
 * - a listing marked location-only is not bookable while `venue_location_only`
 *   is on — so no request is ever made — and bookable again with it off;
 * - with both flags off nothing is asked of the database and every listing is
 *   bookable, as before;
 * - the mark is written under a row lock and audited, and refused with the flag off;
 * - a location-only place offers no instant booking.
 */

import { describe, expect, it } from 'vitest';

import { VenueOffersService } from '../../../src/modules/business/venue/venue-offers.service.js';
import { VenueService } from '../../../src/modules/business/venue/venue.service.js';

const CLAIMED = 'bbbbbbbb-0000-4000-8000-000000000001';
const UNCLAIMED = 'bbbbbbbb-0000-4000-8000-000000000002';
const VERIFIED = 'bbbbbbbb-0000-4000-8000-000000000003';
const PARK = 'bbbbbbbb-0000-4000-8000-000000000004';
const OWNER = 'aaaaaaaa-0000-4000-8000-000000000001';

interface Row {
  id: string;
  owner_user_id: string | null;
  verified_at: Date | null;
  license_verified_at: Date | null;
  mode: string | null;
}

const ROWS: Row[] = [
  { id: CLAIMED, owner_user_id: OWNER, verified_at: null, license_verified_at: null, mode: null },
  { id: UNCLAIMED, owner_user_id: null, verified_at: null, license_verified_at: null, mode: null },
  {
    id: VERIFIED,
    owner_user_id: OWNER,
    verified_at: new Date(),
    license_verified_at: null,
    mode: 'bookable',
  },
  {
    id: PARK,
    owner_user_id: OWNER,
    verified_at: new Date(),
    license_verified_at: null,
    mode: 'location_only',
  },
];

function build(flags: { tiers?: boolean; places?: boolean } = {}) {
  const queries: string[] = [];
  const audits: unknown[] = [];
  const dataSource = {
    query: async (sql: string, params: unknown[]) => {
      queries.push(sql);
      if (sql.includes('LEFT JOIN business_venue_modes')) {
        const ids = params[0] as string[];
        return ROWS.filter((row) => ids.includes(row.id));
      }
      if (sql.includes('FROM business_venue_modes')) {
        const row = ROWS.find((candidate) => candidate.id === params[0]);
        return row?.mode === null || row === undefined ? [] : [{ mode: row.mode }];
      }
      return [];
    },
    transaction: async <T>(run: (manager: unknown) => Promise<T>) =>
      run({
        query: async (sql: string, params: unknown[]) => {
          queries.push(sql);
          if (sql.includes('INSERT INTO business_venue_modes')) {
            const row = ROWS.find((candidate) => candidate.id === params[0]);
            if (row !== undefined) row.mode = params[1] as string;
          }
          return [];
        },
      }),
  };
  const store = {
    findById: async (id: string) =>
      ROWS.some((row) => row.id === id)
        ? { id, venueCapable: true, status: 'published', name: 'Hall' }
        : undefined,
    categoryIdsOf: async () => [],
  };
  const venues = new VenueService(
    dataSource as never,
    store as never,
    {} as never,
    { eligible: async () => ({ eligible: true }) } as never,
    {} as never,
    {} as never,
    { updated: async () => undefined } as never,
    { record: async (entry: unknown) => audits.push(entry) } as never,
    {} as never,
    { find: async () => [] } as never,
    undefined,
    undefined,
    {
      isOn: async (key: string) =>
        (key === 'venue_tiers' && flags.tiers === true) ||
        (key === 'venue_location_only' && flags.places === true),
    } as never,
  );
  return { venues, queries, audits };
}

describe('venue tiers (TASK-241e)', () => {
  it('reports each tier with venue_tiers on, and an unclaimed listing is not bookable', async () => {
    const { venues } = build({ tiers: true });
    const facts = await venues.placeFactsFor([CLAIMED, UNCLAIMED, VERIFIED]);
    expect(facts.get(CLAIMED)).toEqual({ tier: 'claimed', bookable: true });
    expect(facts.get(UNCLAIMED)).toEqual({ tier: 'listed', bookable: false });
    expect(facts.get(VERIFIED)).toEqual({ tier: 'verified', bookable: true });
    expect(await venues.isEligibleVenue(UNCLAIMED)).toBe(false);
    expect(await venues.isEligibleVenue(CLAIMED)).toBe(true);
  });

  it('with both flags off asks nothing and every listing is bookable', async () => {
    const { venues, queries } = build();
    const facts = await venues.placeFactsFor([UNCLAIMED, PARK]);
    expect([...facts.values()]).toEqual([
      { tier: null, bookable: true },
      { tier: null, bookable: true },
    ]);
    expect(queries).toEqual([]);
    expect(await venues.isEligibleVenue(UNCLAIMED)).toBe(true);
  });
});

describe('location-only places (TASK-241f)', () => {
  it('a place is not bookable with the flag on, and reports no tier with tiers off', async () => {
    const { venues } = build({ places: true });
    expect((await venues.placeFactsFor([PARK])).get(PARK)).toEqual({ tier: null, bookable: false });
    expect(await venues.isEligibleVenue(PARK)).toBe(false);
    // An unclaimed listing is a venue as before while tiers are off.
    expect(await venues.isEligibleVenue(UNCLAIMED)).toBe(true);
  });

  it('marks a listing under a row lock, audited, and refuses with the flag off', async () => {
    const { venues, queries, audits } = build({ places: true });
    expect(await venues.setMode(CLAIMED, 'location_only', OWNER)).toBe('location_only');
    expect(queries.some((sql) => sql.includes('FOR UPDATE'))).toBe(true);
    expect(audits).toHaveLength(1);
    expect(await venues.modeOf(CLAIMED)).toBe('location_only');
    await venues.setMode(CLAIMED, 'bookable', OWNER);

    const off = build();
    await expect(off.venues.setMode(CLAIMED, 'location_only', OWNER)).rejects.toThrow(
      'not available yet',
    );
  });

  it('offers no instant booking at a place', async () => {
    const offers = new VenueOffersService(
      {
        getRepository: () => ({
          findOne: async () => ({ instantBook: true, minNoticeHours: 24 }),
        }),
        query: async () => [{ mode: 'location_only' }],
      } as never,
      {
        findById: async () => ({
          ownerUserId: OWNER,
          verifiedAt: new Date(),
          licenseVerifiedAt: null,
        }),
      } as never,
      {} as never,
      { isOn: async () => true } as never,
      {} as never,
      {} as never,
      {} as never,
      {} as never,
    );
    expect(await offers.instantOffer(PARK, 'type')).toEqual({
      instantBook: false,
      minNoticeHours: 24,
      tier: 'verified',
    });
  });
});
