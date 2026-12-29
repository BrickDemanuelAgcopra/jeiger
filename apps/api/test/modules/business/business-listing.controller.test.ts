/**
 * `BusinessListingController` below the guards (`BIZ-1`, `BIZ-4`, feature map §7).
 *
 * `business.service.test.ts` and `hours.service.test.ts` cover the rules; the
 * router sweep covers the permissions and the two capability gates. What is left
 * is this controller's own contract with the dashboard, and four parts of it are
 * worth pinning:
 *
 * 1. **The owner's read differs from the public one in exactly two ways** — it
 *    works on an unpublished listing, and it carries `ownerUserId`. Stated as a
 *    test because the two projections are separate functions that have to stay
 *    that way: one leaking into the other is how a user id ends up on a page
 *    anybody can fetch.
 * 2. **Every write names the actor from the token**, never from the body. The
 *    audit row for a listing change is only worth having if the actor is the one
 *    who authenticated.
 * 3. **An omitted closure reason becomes `null`**, because it is a column; an
 *    omitted *filter* elsewhere in this module stays absent. Both conventions are
 *    deliberate and the difference is easy to get backwards.
 * 4. **`translate()` maps `slug_taken` and `decided` to 409** and everything else
 *    a caller can fix to 400, across three error types — so a dashboard knows
 *    which refusals are worth retrying.
 */

import { BadRequestException, ConflictException, NotFoundException } from '@nestjs/common';
import { describe, expect, it } from 'vitest';

import type { Principal } from '../../../src/modules/identity/identity.types.js';

import { BusinessListingController } from '../../../src/modules/business/business-listing.controller.js';
import { HoursRejectedError } from '../../../src/modules/business/hours/hours.service.js';
import { BusinessRejectedError } from '../../../src/modules/business/listing/business.service.js';
import { VenueRejectedError } from '../../../src/modules/business/venue/venue.service.js';

/** The operator taking every action below. A `Principal`, because the
 *  assertions read `ACTOR.id` — what `as never` would make unreadable. */
const ACTOR = { id: 'a0000000-0000-4000-8000-00000000000a' } as unknown as Principal;
const PARAMS = { businessId: 'b1' } as never;

const businessRow = (over: Record<string, unknown> = {}): Record<string, unknown> => ({
  id: 'b1',
  slug: 'cafe-luna',
  name: 'Caffè Luna',
  description: null,
  specialties: null,
  history: null,
  meetTheOwner: null,
  address: { line1: 'Rua A 1' },
  locationId: 'l1',
  phone: null,
  website: null,
  email: null,
  priceLevel: 2,
  yearsInBusiness: null,
  highlights: [],
  venueCapable: false,
  venueCapacity: null,
  venuePricing: null,
  venueAvailability: null,
  status: 'draft',
  ownerUserId: 'u1',
  claimedAt: null,
  verifiedAt: null,
  licenseVerifiedAt: null,
  createdAt: new Date('2026-01-02T00:00:00.000Z'),
  updatedAt: new Date('2026-01-03T00:00:00.000Z'),
  ...over,
});

const controllerWith = (parts: {
  businesses?: Record<string, unknown>;
  hours?: Record<string, unknown>;
  venues?: Record<string, unknown>;
}): BusinessListingController =>
  new BusinessListingController(
    {
      get: async () => businessRow(),
      aggregate: async () => ({
        coordinates: { latitude: 38.7, longitude: -9.1 },
        categories: [{ categoryId: 'c1', isPrimary: true }],
        attributes: [],
      }),
      ...parts.businesses,
    } as never,
    (parts.hours ?? {}) as never,
    (parts.venues ?? {}) as never,
    {} as never,
    {} as never,
  );

describe('the owner’s read', () => {
  it('works on an unpublished listing and carries the owner', async () => {
    // The two differences from the public projection, asserted together because
    // they are the reason the two exist separately.
    const controller = controllerWith({});

    const response = await controller.get(PARAMS);

    expect(response.status).toBe('draft');
    expect(response.ownerUserId).toBe('u1');
  });

  it('derives the categories and the primary one from the aggregate', async () => {
    const controller = controllerWith({
      businesses: {
        get: async () => businessRow(),
        aggregate: async () => ({
          coordinates: null,
          categories: [
            { categoryId: 'c1', isPrimary: false },
            { categoryId: 'c2', isPrimary: true },
          ],
          attributes: [{ attributeId: 'a1', value: 'yes' }],
        }),
      },
    });

    const response = await controller.get(PARAMS);

    expect(response.categoryIds).toEqual(['c1', 'c2']);
    expect(response.primaryCategoryId).toBe('c2');
    expect(response.attributes).toEqual([{ attributeId: 'a1', value: 'yes' }]);
  });

  it('answers a null primary category when nothing is flagged', async () => {
    const controller = controllerWith({
      businesses: {
        get: async () => businessRow(),
        aggregate: async () => ({ coordinates: null, categories: [], attributes: [] }),
      },
    });

    expect((await controller.get(PARAMS)).primaryCategoryId).toBeNull();
  });

  it('renders the four nullable dates as ISO strings or null', async () => {
    const controller = controllerWith({
      businesses: {
        get: async () =>
          businessRow({
            claimedAt: new Date('2026-02-01T00:00:00.000Z'),
            verifiedAt: new Date('2026-02-02T00:00:00.000Z'),
            licenseVerifiedAt: new Date('2026-02-03T00:00:00.000Z'),
          }),
        aggregate: async () => ({ coordinates: null, categories: [], attributes: [] }),
      },
    });

    expect(await controller.get(PARAMS)).toMatchObject({
      claimedAt: '2026-02-01T00:00:00.000Z',
      verifiedAt: '2026-02-02T00:00:00.000Z',
      licenseVerifiedAt: '2026-02-03T00:00:00.000Z',
      createdAt: '2026-01-02T00:00:00.000Z',
      updatedAt: '2026-01-03T00:00:00.000Z',
    });
  });
});

describe('the listing writes', () => {
  it('answers only the id and slug from an edit, naming the actor', async () => {
    const calls: unknown[][] = [];
    const controller = controllerWith({
      businesses: {
        update: async (...args: unknown[]) => {
          calls.push(args);
          return businessRow({ slug: 'cafe-luna-2' });
        },
      },
    });

    expect(await controller.update(ACTOR, PARAMS, { description: 'new' } as never)).toEqual({
      id: 'b1',
      slug: 'cafe-luna-2',
    });
    expect(calls[0]).toEqual(['b1', { description: 'new' }, ACTOR.id]);
  });

  it('replaces the categories with the primary named separately', async () => {
    const calls: unknown[][] = [];
    const controller = controllerWith({
      businesses: {
        setCategories: async (...args: unknown[]) => {
          calls.push(args);
        },
      },
    });

    expect(
      await controller.setCategories(ACTOR, PARAMS, {
        categoryIds: ['c1', 'c2'],
        primaryCategoryId: 'c2',
      } as never),
    ).toBeUndefined();
    expect(calls[0]).toEqual(['b1', ['c1', 'c2'], 'c2', ACTOR.id]);
  });

  it('writes and unwrites one attribute, including a falsy value', async () => {
    const calls: unknown[][] = [];
    const controller = controllerWith({
      businesses: {
        putAttribute: async (...args: unknown[]) => {
          calls.push(args);
        },
        removeAttribute: async (...args: unknown[]) => {
          calls.push(args);
        },
      },
    });

    // `false` is an answer, not an absence: "no outdoor seating" is a fact the
    // `TAX-3` filters rely on.
    await controller.putAttribute(
      ACTOR,
      { businessId: 'b1', attributeId: 'a1' } as never,
      {
        value: false,
      } as never,
    );
    await controller.removeAttribute(ACTOR, { businessId: 'b1', attributeId: 'a1' } as never);

    expect(calls[0]).toEqual(['b1', 'a1', false, ACTOR.id]);
    expect(calls[1]).toEqual(['b1', 'a1', ACTOR.id]);
  });

  it('answers what the listing may choose from (TASK-325)', async () => {
    const controller = controllerWith({
      businesses: {
        highlightOptions: async (businessId: string) => ({
          options: ['wifi'],
          selected: [businessId],
        }),
      },
    });
    expect(await controller.highlightOptions(PARAMS)).toEqual({
      options: ['wifi'],
      selected: ['b1'],
    });
  });

  it('answers the highlights now held, including the empty set', async () => {
    // `business.highlight_keys` ships empty, so on a fresh platform `[]` is the
    // only legal write — and it has to answer as a success rather than look
    // like a stub.
    const calls: unknown[][] = [];
    const controller = controllerWith({
      businesses: {
        setHighlights: async (...args: unknown[]) => {
          calls.push(args);
          return args[1];
        },
      },
    });

    expect(await controller.setHighlights(ACTOR, PARAMS, { highlights: [] } as never)).toEqual({
      highlights: [],
    });
    expect(
      await controller.setHighlights(ACTOR, PARAMS, {
        highlights: ['outdoor_seating'],
      } as never),
    ).toEqual({ highlights: ['outdoor_seating'] });
    expect(calls[0]).toEqual(['b1', [], ACTOR.id]);
  });
});

describe('the hours editor', () => {
  it('answers the whole schedule and the live state in one response', async () => {
    const controller = controllerWith({
      hours: {
        scheduleOf: async () => ({
          schedule: { weekly: [{ day: 1 }], special: [], holidays: [], closures: [] },
          timezone: 'Europe/Lisbon',
        }),
        openState: async () => ({ open: true }),
      },
    });

    expect(await controller.schedule(PARAMS)).toEqual({
      weekly: [{ day: 1 }],
      special: [],
      holidays: [],
      closures: [],
      timezone: 'Europe/Lisbon',
      openState: { open: true },
    });
  });

  it('replaces the weekly hours and answers what is now held', async () => {
    const calls: unknown[][] = [];
    const controller = controllerWith({
      hours: {
        setWeeklyHours: async (...args: unknown[]) => {
          calls.push(args);
          return args[1];
        },
      },
    });

    expect(
      await controller.setHours(ACTOR, PARAMS, {
        hours: [{ day: 1, open: '09:00', close: '17:00' }],
      } as never),
    ).toEqual({ hours: [{ day: 1, open: '09:00', close: '17:00' }] });
    expect(calls[0]?.[2]).toBe(ACTOR.id);
  });

  it('sets the timezone, writes one dated override and removes it', async () => {
    const calls: unknown[][] = [];
    const controller = controllerWith({
      hours: {
        setTimezone: async (...args: unknown[]) => {
          calls.push(args);
        },
        putSpecialHours: async (...args: unknown[]) => {
          calls.push(args);
          return args[1];
        },
        removeSpecialHours: async (...args: unknown[]) => {
          calls.push(args);
        },
        setHolidayTemplate: async (...args: unknown[]) => {
          calls.push(args);
        },
      },
    });

    await controller.setTimezone(ACTOR, PARAMS, { timezone: 'Europe/Lisbon' } as never);
    const written = await controller.putSpecialHours(ACTOR, PARAMS, {
      date: '2026-12-25',
      closed: true,
    } as never);
    await controller.removeSpecialHours(ACTOR, {
      businessId: 'b1',
      date: '2026-12-25',
    } as never);
    await controller.adoptTemplate(ACTOR, PARAMS, { templateId: 't1' } as never);
    // `null` drops the template, which is the same route rather than a delete.
    await controller.adoptTemplate(ACTOR, PARAMS, { templateId: null } as never);

    expect(calls[0]).toEqual(['b1', 'Europe/Lisbon', ACTOR.id]);
    expect(written).toEqual({ date: '2026-12-25', closed: true });
    expect(calls[2]).toEqual(['b1', '2026-12-25', ACTOR.id]);
    expect(calls[3]).toEqual(['b1', 't1', ACTOR.id]);
    expect(calls[4]).toEqual(['b1', null, ACTOR.id]);
  });
});

describe('closures', () => {
  it('lists this listing’s closures', async () => {
    const ids: unknown[] = [];
    const controller = controllerWith({
      hours: {
        closures: async (id: unknown) => {
          ids.push(id);
          return [{ id: 'cl1', status: 'requested' }];
        },
      },
    });

    expect(await controller.closures(PARAMS)).toEqual([{ id: 'cl1', status: 'requested' }]);
    expect(ids).toEqual(['b1']);
  });

  it('defaults an omitted reason to null, because it is a column', async () => {
    const calls: unknown[][] = [];
    const controller = controllerWith({
      hours: {
        requestClosure: async (...args: unknown[]) => {
          calls.push(args);
          return { id: 'cl1', status: 'requested' };
        },
      },
    });

    await controller.requestClosure(ACTOR, PARAMS, {
      kind: 'temporary',
      startsOn: '2026-08-01',
      endsOn: '2026-08-15',
    } as never);
    await controller.requestClosure(ACTOR, PARAMS, {
      kind: 'permanent',
      startsOn: '2026-09-01',
      endsOn: null,
      reason: 'retiring',
    } as never);

    expect(calls[0]?.[1]).toEqual({
      kind: 'temporary',
      startsOn: '2026-08-01',
      endsOn: '2026-08-15',
      reason: null,
    });
    expect(calls[1]?.[1]).toMatchObject({ reason: 'retiring', endsOn: null });
  });

  it('asks for a reopen by closure id', async () => {
    const calls: unknown[][] = [];
    const controller = controllerWith({
      hours: {
        requestReopen: async (...args: unknown[]) => {
          calls.push(args);
          return { id: 'cl1', reopenRequestedAt: '2026-09-02T00:00:00.000Z' };
        },
      },
    });

    expect(
      await controller.requestReopen(ACTOR, { businessId: 'b1', closureId: 'cl1' } as never),
    ).toEqual({ id: 'cl1', reopenRequestedAt: '2026-09-02T00:00:00.000Z' });
    expect(calls[0]).toEqual(['b1', 'cl1', ACTOR.id]);
  });
});

describe('the venue block', () => {
  it('answers only the capability and the capacity', async () => {
    const calls: unknown[][] = [];
    const controller = controllerWith({
      venues: {
        setCapability: async (...args: unknown[]) => {
          calls.push(args);
          return businessRow({ venueCapable: true, venueCapacity: 40, ownerUserId: 'u1' });
        },
      },
    });

    const response = await controller.setVenue(ACTOR, PARAMS, {
      venueCapable: true,
      venueCapacity: 40,
    } as never);

    // Not the whole row: this is a PUT on one block, and returning the listing
    // would make a dashboard think it had a fresh copy of everything.
    expect(response).toEqual({ venueCapable: true, venueCapacity: 40 });
    expect(calls[0]?.[2]).toBe(ACTOR.id);
  });
});

describe('translate()', () => {
  const run = async (error: Error): Promise<unknown> =>
    controllerWith({
      businesses: {
        get: async () => {
          throw error;
        },
      },
    }).get(PARAMS);

  it('maps not_found to 404 across all three error types', async () => {
    await Promise.all(
      [
        new BusinessRejectedError('not_found', 'gone'),
        new HoursRejectedError('not_found', 'gone'),
        new VenueRejectedError('not_found', 'gone'),
      ].map(async (error) =>
        expect(run(error), error.name).rejects.toBeInstanceOf(NotFoundException),
      ),
    );
  });

  it('maps a taken slug and a decided closure to 409', async () => {
    await expect(run(new BusinessRejectedError('slug_taken', 'taken'))).rejects.toBeInstanceOf(
      ConflictException,
    );
    await expect(run(new HoursRejectedError('decided', 'already decided'))).rejects.toBeInstanceOf(
      ConflictException,
    );
  });

  it('maps everything a caller can fix to 400', async () => {
    await Promise.all(
      [
        new BusinessRejectedError('too_long', 'long'),
        new BusinessRejectedError('too_many', 'many'),
        new BusinessRejectedError('unknown_category', 'no such category'),
        new BusinessRejectedError('unknown_attribute', 'no such attribute'),
        new BusinessRejectedError('invalid_attribute', 'wrong type'),
        new BusinessRejectedError('unknown_highlight', 'no such highlight'),
        new BusinessRejectedError('invalid_coordinates', 'off the planet'),
        new BusinessRejectedError('no_primary_category', 'pick one'),
        new HoursRejectedError('overlap', 'clash'),
        new HoursRejectedError('invalid_timezone', 'bad zone'),
        new HoursRejectedError('invalid_schedule', 'bad schedule'),
        new VenueRejectedError('invalid', 'bad'),
        new VenueRejectedError('too_large', 'too big'),
      ].map(async (error) =>
        expect(run(error), error.message).rejects.toBeInstanceOf(BadRequestException),
      ),
    );
  });

  it('rethrows anything that is not a domain refusal', async () => {
    const boom = new TypeError('nope');
    await expect(run(boom)).rejects.toBe(boom);
  });

  it('translates on the hours and venue routes too', async () => {
    const controller = controllerWith({
      hours: {
        setWeeklyHours: async () => {
          throw new HoursRejectedError('overlap', 'clash');
        },
        requestReopen: async () => {
          throw new HoursRejectedError('decided', 'already lifted');
        },
      },
      venues: {
        setCapability: async () => {
          throw new VenueRejectedError('too_large', 'over the cap');
        },
      },
    });

    await expect(controller.setHours(ACTOR, PARAMS, { hours: [] } as never)).rejects.toBeInstanceOf(
      BadRequestException,
    );
    await expect(
      controller.requestReopen(ACTOR, { businessId: 'b1', closureId: 'cl1' } as never),
    ).rejects.toBeInstanceOf(ConflictException);
    await expect(
      controller.setVenue(ACTOR, PARAMS, { venueCapable: true } as never),
    ).rejects.toBeInstanceOf(BadRequestException);
  });
});
