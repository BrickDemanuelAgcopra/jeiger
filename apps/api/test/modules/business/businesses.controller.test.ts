/**
 * The public business surface's projection and its 404 (`BIZ-1`, `BIZ-4`).
 *
 * Everything on this controller is `@Public()`, so the *projection* is the
 * privacy boundary rather than a guard. Three properties are worth holding onto:
 *
 * 1. **`ownerUserId` is always null on a public page.** It is a user id, and the
 *    field exists on the response type only because the dashboard fills it in.
 *    A spread of the row would publish it, which is why the projection is a
 *    whitelist.
 * 2. **Anything not published is a 404, and so is a service error.** A 403 would
 *    confirm a listing exists at a slug and let somebody enumerate the §8 queue;
 *    a thrown `BusinessRejectedError` is caught and becomes the same 404, so the
 *    two cases are indistinguishable from outside.
 * 3. **`near` is only passed when *both* coordinates arrive.** A latitude with no
 *    longitude is not half a point — it would be a radius search around a
 *    meridian, which silently returns a different set of venues.
 */

import { NotFoundException } from '@nestjs/common';
import { PATH_METADATA } from '@nestjs/common/constants';
import { describe, expect, it } from 'vitest';

import { BusinessesController } from '../../../src/modules/business/businesses.controller.js';
import { BusinessRejectedError } from '../../../src/modules/business/listing/business.service.js';

/** A signed-out request: the public routes read `request.user` (TASK-266). */
const ANON = {} as never;

const businessRow = (over: Record<string, unknown> = {}): Record<string, unknown> => ({
  id: 'b1',
  slug: 'cafe-luna',
  name: 'Caffè Luna',
  description: 'A small room with good coffee.',
  specialties: null,
  history: null,
  meetTheOwner: null,
  address: { line1: 'Rua A 1', city: 'Lisbon', country: 'PT' },
  locationId: 'l1',
  phone: '+351000000000',
  website: null,
  email: null,
  priceLevel: 2,
  yearsInBusiness: 4,
  highlights: ['outdoor_seating'],
  venueCapable: true,
  venueCapacity: 40,
  venuePricing: null,
  venueAvailability: null,
  status: 'published',
  ownerUserId: 'u-secret',
  claimedAt: new Date('2026-01-01T00:00:00.000Z'),
  verifiedAt: null,
  licenseVerifiedAt: null,
  createdAt: new Date('2026-01-02T00:00:00.000Z'),
  updatedAt: new Date('2026-01-03T00:00:00.000Z'),
  ...over,
});

/** P82: nothing bought and nothing verified — the shipped state of a Free page. */
const NO_UPGRADES = {
  branding: false,
  highlights: false,
  verifiedLicense: false,
  portfolio: false,
} as const;

const controllerWith = (parts: {
  businesses?: Record<string, unknown>;
  hours?: Record<string, unknown>;
  venues?: Record<string, unknown>;
  badges?: Record<string, unknown>;
  upgrades?: Record<string, unknown>;
  posts?: Record<string, unknown>;
  portfolio?: Record<string, unknown>;
  digests?: Record<string, unknown>;
  rbac?: Record<string, unknown>;
}): BusinessesController =>
  new BusinessesController(
    {
      aggregate: async () => ({
        coordinates: { latitude: 38.7, longitude: -9.1 },
        categories: [
          { categoryId: 'c-secondary', isPrimary: false },
          { categoryId: 'c-primary', isPrimary: true },
        ],
        attributes: [{ attributeId: 'a1', value: true }],
      }),
      configContext: async () => ({ region: 'PT' }),
      ...parts.businesses,
    } as never,
    {
      openState: async () => ({ open: true, until: '17:00' }),
      timezoneOf: async () => 'Europe/Lisbon',
      ...parts.hours,
    } as never,
    { isEligibleVenue: async () => true, ...parts.venues } as never,
    {
      badgesOf: async () => ['verified'],
      certifiedProgramsOf: async () => [],
      ...parts.badges,
    } as never,
    { upgradesFor: async () => NO_UPGRADES, ...parts.upgrades } as never,
    { listPublic: async () => ({ items: [], total: 0 }), ...parts.posts } as never,
    { listFor: async () => [], ...parts.portfolio } as never,
    // P84b: `null` is what every listing answers until an operator turns
    // `ai_business_digest` on, so it is what the default fixture says.
    { digestFor: async () => null, ...parts.digests } as never,
    (parts.rbac ?? undefined) as never,
  );

describe('route ordering', () => {
  it('declares /venues before /:idOrSlug', () => {
    const handlers = BusinessesController.prototype as unknown as Record<string, object>;
    const paths = ['searchVenues', 'get', 'schedule'].map(
      (handler) => Reflect.getMetadata(PATH_METADATA, handlers[handler] as object) as string,
    );

    expect(paths[0]).toBe('venues');
    expect(paths.indexOf('venues')).toBeLessThan(paths.indexOf(':idOrSlug'));
  });
});

describe('the public projection', () => {
  it('says whether the listing is a bookable venue — what Create Event here renders from', async () => {
    const asked: string[] = [];
    const bookable = controllerWith({
      businesses: { getByIdOrSlug: async () => businessRow() },
      venues: {
        isEligibleVenue: async (id: string) => {
          asked.push(id);
          return false;
        },
      },
    });
    expect((await bookable.get(ANON, { idOrSlug: 'b1' } as never)).venueBookable).toBe(false);
    expect(asked).toEqual(['b1']);

    // A listing nobody marked venue-capable is not asked about at all.
    const plain = controllerWith({
      businesses: { getByIdOrSlug: async () => businessRow({ venueCapable: false }) },
      venues: {
        isEligibleVenue: async () => {
          throw new Error('should not be asked');
        },
      },
    });
    expect((await plain.get(ANON, { idOrSlug: 'b1' } as never)).venueBookable).toBe(false);
  });

  // TASK-106o · q1101: the page shows each program's label and reads its
  // fair-price ranges in the country the listing's rules resolve at.
  it('names the programs behind a certified badge, and the listing’s region', async () => {
    const program = { programId: 'p1', badgeLabel: 'Certified Plumber' };
    const controller = controllerWith({
      businesses: { getByIdOrSlug: async () => businessRow() },
      badges: {
        badgesOf: async () => ['certified'],
        certifiedProgramsOf: async (id: string) => (id === 'b1' ? [program] : []),
      },
    });
    const response = await controller.get(ANON, { idOrSlug: 'b1' } as never);
    expect(response.certifiedPrograms).toEqual([program]);
    expect(response.region).toBe('PT');
  });

  it('never publishes who owns the listing', async () => {
    const controller = controllerWith({
      businesses: { getByIdOrSlug: async () => businessRow() },
    });

    const response = await controller.get(ANON, { idOrSlug: 'cafe-luna' } as never);

    expect(response.ownerUserId).toBeNull();
    expect(JSON.stringify(response)).not.toContain('u-secret');
  });

  it('derives the categories and finds the primary one', async () => {
    const controller = controllerWith({
      businesses: { getByIdOrSlug: async () => businessRow() },
    });

    const response = await controller.get(ANON, { idOrSlug: 'b1' } as never);

    expect(response.categoryIds).toEqual(['c-secondary', 'c-primary']);
    expect(response.primaryCategoryId).toBe('c-primary');
  });

  it('answers a null primary category when none is flagged', async () => {
    const controller = controllerWith({
      businesses: {
        getByIdOrSlug: async () => businessRow(),
        aggregate: async () => ({
          coordinates: null,
          categories: [{ categoryId: 'c1', isPrimary: false }],
          attributes: [],
        }),
      },
    });

    expect((await controller.get(ANON, { idOrSlug: 'b1' } as never)).primaryCategoryId).toBeNull();
  });

  it('renders every nullable date as an ISO string or null', async () => {
    const controller = controllerWith({
      businesses: {
        getByIdOrSlug: async () =>
          businessRow({
            verifiedAt: new Date('2026-02-01T00:00:00.000Z'),
            licenseVerifiedAt: null,
            claimedAt: null,
          }),
      },
    });

    const response = await controller.get(ANON, { idOrSlug: 'b1' } as never);

    expect(response).toMatchObject({
      claimedAt: null,
      verifiedAt: '2026-02-01T00:00:00.000Z',
      licenseVerifiedAt: null,
      createdAt: '2026-01-02T00:00:00.000Z',
      updatedAt: '2026-01-03T00:00:00.000Z',
    });
  });

  it('carries the badges, the live open state and the timezone', async () => {
    const controller = controllerWith({
      businesses: { getByIdOrSlug: async () => businessRow() },
    });

    const response = await controller.get(ANON, { idOrSlug: 'b1' } as never);

    expect(response.badges).toEqual(['verified']);
    expect(response.openState).toEqual({ open: true, until: '17:00' });
    expect(response.timezone).toBe('Europe/Lisbon');
  });

  it('asks the badge service with the listing’s own config context', async () => {
    // Badges are region-scoped, so a listing in Portugal must not be evaluated
    // against the global context.
    const seen: unknown[][] = [];
    const controller = controllerWith({
      businesses: {
        getByIdOrSlug: async () => businessRow(),
        configContext: async (locationId: unknown) => ({ region: 'PT', locationId }),
      },
      badges: {
        badgesOf: async (...args: unknown[]) => {
          seen.push(args);
          return [];
        },
      },
    });

    await controller.get(ANON, { idOrSlug: 'b1' } as never);

    expect(seen[0]?.[1]).toEqual({ region: 'PT', locationId: 'l1' });
  });
});

describe('an unpublished listing', () => {
  it('is a 404 for every status that is not published', async () => {
    await Promise.all(
      ['draft', 'pending', 'suspended', 'removed'].map(async (status) => {
        const controller = controllerWith({
          businesses: { getByIdOrSlug: async () => businessRow({ status }) },
        });

        await expect(
          controller.get(ANON, { idOrSlug: 'b1' } as never),
          status,
        ).rejects.toBeInstanceOf(NotFoundException);
      }),
    );
  });

  it('is a 404 when the service refused, so the two are indistinguishable', async () => {
    const controller = controllerWith({
      businesses: {
        getByIdOrSlug: async () => {
          throw new BusinessRejectedError('not_found', 'No such business.');
        },
      },
    });

    await expect(controller.get(ANON, { idOrSlug: 'nope' } as never)).rejects.toBeInstanceOf(
      NotFoundException,
    );
  });

  it('hides the schedule of an unpublished listing too', async () => {
    const controller = controllerWith({
      businesses: { getByIdOrSlug: async () => businessRow({ status: 'pending' }) },
    });

    await expect(controller.schedule(ANON, { idOrSlug: 'b1' } as never)).rejects.toBeInstanceOf(
      NotFoundException,
    );
  });
});

/** TASK-266: only `editor` may edit the listing. */
const onlyEditor = (userId: string, permission: string): boolean =>
  userId === 'editor' && permission === 'permission.business.edit';

describe('a pending listing its own editor is working on (TASK-266)', () => {
  const pending = (can: (userId: string, permission: string, scope: string) => boolean) =>
    controllerWith({
      businesses: { getByIdOrSlug: async () => businessRow({ status: 'pending' }) },
      hours: {
        scheduleOf: async () => ({
          schedule: { weekly: [], special: [], holidays: [], closures: [] },
          timezone: 'Europe/Lisbon',
        }),
      },
      rbac: { can: async (u: string, p: string, sc: string) => can(u, p, sc) },
    });
  const editor = { user: { id: 'editor' } } as never;
  const stranger = { user: { id: 'stranger' } } as never;
  it('reads for an account that may edit it', async () => {
    await expect(
      pending(onlyEditor).get(editor, { idOrSlug: 'b1' } as never),
    ).resolves.toBeTruthy();
    await expect(
      pending(onlyEditor).schedule(editor, { idOrSlug: 'b1' } as never),
    ).resolves.toBeTruthy();
  });

  it('is still a 404 for anybody else, signed in or not', async () => {
    await expect(
      pending(onlyEditor).get(stranger, { idOrSlug: 'b1' } as never),
    ).rejects.toBeInstanceOf(NotFoundException);
    await expect(pending(onlyEditor).get(ANON, { idOrSlug: 'b1' } as never)).rejects.toBeInstanceOf(
      NotFoundException,
    );
  });
});

describe('the schedule', () => {
  it('answers the whole week, the timezone and the live state in one response', async () => {
    const controller = controllerWith({
      businesses: { getByIdOrSlug: async () => businessRow() },
      hours: {
        scheduleOf: async () => ({
          schedule: {
            weekly: [{ day: 1, open: '09:00', close: '17:00' }],
            special: [{ date: '2026-12-25', closed: true }],
            holidays: [{ date: '2026-01-01', label: 'New Year' }],
            closures: [],
          },
          timezone: 'Europe/Lisbon',
        }),
        openState: async () => ({ open: false, nextOpen: '2026-01-04T09:00:00.000Z' }),
        timezoneOf: async () => 'Europe/Lisbon',
      },
    });

    expect(await controller.schedule(ANON, { idOrSlug: 'b1' } as never)).toEqual({
      weekly: [{ day: 1, open: '09:00', close: '17:00' }],
      special: [{ date: '2026-12-25', closed: true }],
      holidays: [{ date: '2026-01-01', label: 'New Year' }],
      closures: [],
      timezone: 'Europe/Lisbon',
      openState: { open: false, nextOpen: '2026-01-04T09:00:00.000Z' },
    });
  });
});

describe('the venue search', () => {
  it('sends nothing the caller did not ask for', async () => {
    const calls: unknown[] = [];
    const controller = controllerWith({
      venues: {
        search: async (query: unknown) => {
          calls.push(query);
          return { items: [], hasMore: false };
        },
      },
    });

    await controller.searchVenues({} as never);

    expect(calls[0]).toEqual({});
  });

  it('builds `near` only when both coordinates arrive', async () => {
    const calls: Record<string, unknown>[] = [];
    const controller = controllerWith({
      venues: {
        search: async (query: Record<string, unknown>) => {
          calls.push(query);
          return { items: [], hasMore: false };
        },
      },
    });

    await controller.searchVenues({ lat: 38.7 } as never);
    await controller.searchVenues({ lon: -9.1 } as never);
    await controller.searchVenues({ lat: 38.7, lon: -9.1 } as never);

    // Half a point is not a point: a radius search around a meridian silently
    // returns a different set of venues.
    expect(calls[0]?.['near']).toBeUndefined();
    expect(calls[1]?.['near']).toBeUndefined();
    expect(calls[2]?.['near']).toEqual({ latitude: 38.7, longitude: -9.1 });
  });

  it('accepts a zero coordinate, which is on the equator and not absent', async () => {
    const calls: Record<string, unknown>[] = [];
    const controller = controllerWith({
      venues: {
        search: async (query: Record<string, unknown>) => {
          calls.push(query);
          return { items: [], hasMore: false };
        },
      },
    });

    await controller.searchVenues({ lat: 0, lon: 0 } as never);

    expect(calls[0]?.['near']).toEqual({ latitude: 0, longitude: 0 });
  });

  it('passes every other filter through and keeps `hasMore`', async () => {
    const calls: unknown[] = [];
    const controller = controllerWith({
      venues: {
        search: async (query: unknown) => {
          calls.push(query);
          return { items: [{ id: 'b1' }], hasMore: true };
        },
      },
    });

    const result = await controller.searchVenues({
      q: 'garden',
      lat: 38.7,
      lon: -9.1,
      radiusKm: 5,
      minCapacity: 20,
      categoryId: 'c1',
      limit: 10,
    } as never);

    expect(calls[0]).toEqual({
      q: 'garden',
      near: { latitude: 38.7, longitude: -9.1 },
      radiusKm: 5,
      minCapacity: 20,
      categoryId: 'c1',
      limit: 10,
    });
    expect(result).toEqual({ items: [{ id: 'b1' }], hasMore: true });
  });
});
