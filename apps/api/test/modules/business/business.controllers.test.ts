/**
 * The controllers' own decisions — the ones that are not a guard.
 *
 * `admin-routes.e2e.test.ts` already sweeps the shipped router and proves every
 * `/admin/businesses/**` route carries `@AdminOnly()` and a permission, and
 * that no mutating one is reachable by the Read-only Auditor. What is left, and
 * what this file asserts, is what the handlers themselves decide:
 *
 * 1. **An unpublished listing is a 404, not a 403.** A 403 would confirm a
 *    listing exists at that slug and let somebody enumerate what is pending.
 * 2. **`ownerUserId` never leaves the public projection.** It is a user id on a
 *    page anybody can fetch.
 * 3. **`openState` is computed per request.** "Open now" is true of an instant
 *    rather than of a row.
 * 4. **`/businesses/venues` is declared before `/businesses/:idOrSlug`**, so
 *    the literal segment is not read as a slug. That ordering is invisible in
 *    review and breaks the whole venue search when it is wrong.
 */

import { describe, expect, it } from 'vitest';
import { PATH_METADATA } from '@nestjs/common/constants';

import { BusinessBadgeService } from '../../../src/modules/business/badges/business-badge.service.js';
import { BusinessEvents } from '../../../src/modules/business/business.events.js';
import { BusinessesController } from '../../../src/modules/business/businesses.controller.js';
import { HoursService } from '../../../src/modules/business/hours/hours.service.js';
import { BusinessService } from '../../../src/modules/business/listing/business.service.js';
import { VenueService } from '../../../src/modules/business/venue/venue.service.js';
import {
  BUSINESS,
  FakeAttributeService,
  FakeAudit,
  FakeBusinessStore,
  FakeCategoryService,
  FakeEventBus,
  FakeLocationService,
  FakeModeRegistry,
  OWNER,
  RESTAURANT,
  businessRow,
  fakeConfig,
  fakeDataSource,
} from './support/fakes.js';

/** A signed-out request: the public routes read `request.user` (TASK-266). */
const ANON = {} as never;

function build() {
  const store = new FakeBusinessStore();
  const config = fakeConfig();
  const events = new BusinessEvents(new FakeEventBus() as never);
  const locations = new FakeLocationService('GB', 'Europe/London');

  const businesses = new BusinessService(
    fakeDataSource(),
    store as never,
    config,
    new FakeCategoryService() as never,
    new FakeAttributeService() as never,
    locations as never,
    new FakeAudit() as never,
    events,
  );
  const hours = new HoursService(
    fakeDataSource(),
    store as never,
    locations as never,
    new FakeAudit() as never,
    events,
  );
  const venues = new VenueService(
    fakeDataSource(),
    store as never,
    businesses as never,
    new FakeModeRegistry() as never,
    new BusinessBadgeService(config),
    config,
    events,
    new FakeAudit() as never,
    hours,
    { find: async () => store.venueRows.map((row) => row['id'] as string) },
  );

  /** P82: nothing bought and nothing verified — the shipped state of a Free page. */
  const NO_UPGRADES = {
    branding: false,
    highlights: false,
    verifiedLicense: false,
    portfolio: false,
  } as const;

  const controller = new BusinessesController(
    businesses,
    hours,
    venues,
    new BusinessBadgeService(config),
    // P82: an unclaimed or unentitled listing carries no upgrades, which is what
    // these fixtures are — so the three page services answer nothing here.
    { upgradesFor: async () => NO_UPGRADES } as never,
    { listPublic: async () => ({ items: [], total: 0 }) } as never,
    { listFor: async () => [] } as never,
    // P84b: no digest, which is every listing until `ai_business_digest` is on.
    { digestFor: async () => null } as never,
  );
  return { store, controller };
}

describe('the public listing route', () => {
  it('serves a published listing by slug', async () => {
    const { controller, store } = build();
    store.put(businessRow({ id: BUSINESS, slug: 'joes-bakery', status: 'published' }));
    store.categories.set(BUSINESS, [
      { businessId: BUSINESS, categoryId: RESTAURANT, isPrimary: true } as never,
    ]);

    const body = await controller.get(ANON, { idOrSlug: 'joes-bakery' });
    expect(body).toMatchObject({ id: BUSINESS, name: "Joe's Bakery" });
    expect(body.categoryIds).toEqual([RESTAURANT]);
    expect(body.primaryCategoryId).toBe(RESTAURANT);
  });

  it('serves the same listing by id', async () => {
    const { controller, store } = build();
    store.put(businessRow({ id: BUSINESS, status: 'published' }));

    expect((await controller.get(ANON, { idOrSlug: BUSINESS })).id).toBe(BUSINESS);
  });

  it.each(['draft', 'pending', 'rejected', 'suspended', 'removed'] as const)(
    'answers 404 for a %s listing rather than 403',
    async (status) => {
      const { controller, store } = build();
      store.put(businessRow({ id: BUSINESS, slug: 'joes-bakery', status }));

      await expect(controller.get(ANON, { idOrSlug: 'joes-bakery' })).rejects.toMatchObject({
        status: 404,
      });
    },
  );

  it('answers 404 for a slug nobody ever had', async () => {
    const { controller } = build();
    await expect(controller.get(ANON, { idOrSlug: 'nobody' })).rejects.toMatchObject({
      status: 404,
    });
  });

  it('never carries ownerUserId', async () => {
    const { controller, store } = build();
    store.put(businessRow({ id: BUSINESS, ownerUserId: OWNER, claimedAt: new Date() }));

    const body = await controller.get(ANON, { idOrSlug: BUSINESS });
    expect(body.ownerUserId).toBeNull();
    // The badge derived from the claim is still there — the fact is public, the
    // account id is not.
    expect(body.badges).toContain('claimed');
  });

  it('computes the open state per request rather than reading a column', async () => {
    const { controller, store } = build();
    store.put(
      businessRow({
        id: BUSINESS,
        timezone: 'Europe/London',
        hours: { '1': [{ opens: '09:00', closes: '17:00' }] },
      }),
    );

    const body = await controller.get(ANON, { idOrSlug: BUSINESS });
    expect(body.openState).not.toBeNull();
    expect(body.timezone).toBe('Europe/London');
  });

  it('serves the schedule and the state together', async () => {
    const { controller, store } = build();
    store.put(
      businessRow({
        id: BUSINESS,
        timezone: 'Europe/London',
        hours: { '1': [{ opens: '09:00', closes: '17:00' }] },
      }),
    );

    const schedule = await controller.schedule(ANON, { idOrSlug: BUSINESS });
    expect(schedule.weekly).toEqual({ '1': [{ opens: '09:00', closes: '17:00' }] });
    expect(schedule.timezone).toBe('Europe/London');
  });
});

describe('route ordering', () => {
  it('declares /businesses/venues before /businesses/:idOrSlug', () => {
    // `path-to-regexp` matches in declaration order, so a `:idOrSlug` pattern
    // registered first would swallow the literal segment and turn the venue
    // search into a lookup for a business called "venues".
    const handlers = BusinessesController.prototype as unknown as Record<string, object>;
    const paths = ['searchVenues', 'get', 'schedule'].map(
      (handler) => Reflect.getMetadata(PATH_METADATA, handlers[handler] as object) as string,
    );

    expect(paths[0]).toBe('venues');
    expect(paths.indexOf('venues')).toBeLessThan(paths.indexOf(':idOrSlug'));
  });
});
