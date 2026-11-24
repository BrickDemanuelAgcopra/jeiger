/**
 * TASK-243g (`BIZ-10`, ADR-181 §5): an offer's external booking page and its
 * "booking system unavailable" mark, as `VenueOffersService` stores and reads
 * them — both behind `venue_external_booking`. A marked outage withdraws instant
 * booking until it is cleared; an external offer takes no instant booking.
 */

import { describe, expect, it } from 'vitest';

import { VenueOffersService } from '../../../src/modules/business/venue/venue-offers.service.js';

const VENUE = 'bbbbbbbb-0000-4000-8000-000000000001';
const TYPE = 'cccccccc-0000-4000-8000-000000000001';
const OWNER = 'aaaaaaaa-0000-4000-8000-000000000001';
const SITE = 'https://bookings.example-lanes.ph/reserve';

interface Stored {
  instantBook: boolean;
  minNoticeHours: number;
  externalBookingUrl: string | null;
  integrationUnavailable: boolean;
}

function offersWith(stored: Stored, flagOn: boolean) {
  const inserted: unknown[] = [];
  const repository = {
    findOne: async () => stored,
    find: async () => [],
    delete: async () => undefined,
    insert: async (rows: unknown[]) => {
      inserted.push(...rows);
    },
  };
  const offers = new VenueOffersService(
    {
      getRepository: () => repository,
      query: async () => [],
      transaction: async <T>(run: (manager: unknown) => Promise<T>) =>
        run({ query: async () => [], getRepository: () => repository }),
    } as never,
    {
      findById: async () => ({
        id: VENUE,
        venueCapable: true,
        ownerUserId: OWNER,
        verifiedAt: new Date(),
        licenseVerifiedAt: null,
        venuePricing: null,
      }),
      categoryIdsOf: async () => [],
    } as never,
    {
      openTo: async () => [
        {
          id: TYPE,
          name: 'Bowling lane',
          status: 'active',
          bookingModel: 'exclusive',
          facilityFields: [],
          eventFields: [],
          categoryIds: [],
        },
      ],
    } as never,
    {
      isOn: async (key: string) =>
        key === 'venue_external_booking'
          ? flagOn
          : key === 'venue_types' || key === 'venue_instant_book',
    } as never,
    { record: async () => undefined } as never,
    { updated: async () => undefined } as never,
    {} as never,
    { get: async () => 'claimed' } as never,
  );
  return { offers, inserted };
}

async function fieldErrorsOf(
  run: () => Promise<unknown>,
): Promise<{ path: string; code: string }[]> {
  try {
    await run();
  } catch (error) {
    const fieldErrors = (error as { fieldErrors?: { path: string; code: string }[] }).fieldErrors;
    if (fieldErrors !== undefined) return fieldErrors.map(({ path, code }) => ({ path, code }));
    throw error;
  }
  throw new Error('expected field errors');
}

describe('an offer’s external booking page and outage mark (TASK-243g)', () => {
  const instant: Stored = {
    instantBook: true,
    minNoticeHours: 24,
    externalBookingUrl: null,
    integrationUnavailable: false,
  };

  it('a booking system marked unavailable withdraws instant booking; cleared, it is back', async () => {
    const down = offersWith({ ...instant, integrationUnavailable: true }, true).offers;
    expect((await down.instantOffer(VENUE, TYPE))?.instantBook).toBe(false);
    const up = offersWith(instant, true).offers;
    expect((await up.instantOffer(VENUE, TYPE))?.instantBook).toBe(true);
  });

  it('with the flag off, neither the mark nor the link changes anything', async () => {
    const { offers } = offersWith(
      { ...instant, integrationUnavailable: true, externalBookingUrl: SITE },
      false,
    );
    expect((await offers.instantOffer(VENUE, TYPE))?.instantBook).toBe(true);
    expect(await offers.externalBookingUrl(VENUE, TYPE)).toBeNull();
  });

  it('answers the stored page while the flag is on', async () => {
    const { offers } = offersWith({ ...instant, externalBookingUrl: SITE }, true);
    expect(await offers.externalBookingUrl(VENUE, TYPE)).toBe(SITE);
  });

  it('stores the page and the mark', async () => {
    const { offers, inserted } = offersWith(instant, true);
    await offers.replace(
      VENUE,
      {
        items: [
          {
            venueTypeId: TYPE,
            units: 8,
            details: {},
            externalBookingUrl: SITE,
            integrationUnavailable: true,
          },
        ],
      },
      OWNER,
    );
    expect(inserted).toEqual([
      expect.objectContaining({
        venueTypeId: TYPE,
        externalBookingUrl: SITE,
        integrationUnavailable: true,
        instantBook: false,
      }),
    ]);
  });

  it('refuses an external page beside instant booking, and both fields while the flag is off', async () => {
    const both = offersWith(instant, true).offers;
    expect(
      await fieldErrorsOf(() =>
        both.replace(
          VENUE,
          {
            items: [
              {
                venueTypeId: TYPE,
                units: 8,
                details: {},
                instantBook: true,
                externalBookingUrl: SITE,
              },
            ],
          },
          OWNER,
        ),
      ),
    ).toEqual([{ path: 'items.0.instantBook', code: 'external' }]);

    const off = offersWith(instant, false).offers;
    expect(
      await fieldErrorsOf(() =>
        off.replace(
          VENUE,
          {
            items: [
              {
                venueTypeId: TYPE,
                units: 8,
                details: {},
                externalBookingUrl: SITE,
                integrationUnavailable: true,
              },
            ],
          },
          OWNER,
        ),
      ),
    ).toEqual([
      { path: 'items.0.externalBookingUrl', code: 'not_available' },
      { path: 'items.0.integrationUnavailable', code: 'not_available' },
    ]);
  });

  it('refuses a page that is not a vetted https address', async () => {
    const { offers } = offersWith(instant, true);
    const bad = [
      'http://lanes.ph/book',
      'https://192.168.1.4/book',
      'https://localhost/book',
      'https://user:pw@lanes.ph/book',
      'https://lanes.invalid/book',
      'javascript:alert(1)',
    ];
    await Promise.all(
      bad.map(async (externalBookingUrl) =>
        expect(
          offers.replace(
            VENUE,
            { items: [{ venueTypeId: TYPE, units: 8, details: {}, externalBookingUrl }] },
            OWNER,
          ),
        ).rejects.toThrow('not well formed'),
      ),
    );
  });
});
