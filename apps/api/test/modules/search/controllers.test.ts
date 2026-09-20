/**
 * The two search controllers.
 *
 * `shapeQuery` is where a flat, linkable query string becomes the nested shape
 * `SearchQuerySchema` validates, and a mistake in it is a filter silently not
 * applied — the one class of bug a search cannot show you. The rest asserts the
 * two things about the admin surface that `admin-routes.e2e.test.ts` sweeps for
 * in aggregate but does not read individually: which permission each route
 * names, and that a rebuild is enqueued rather than run.
 *
 * Since P83b it also holds `POST /search/voice` to what the module README says
 * bounds it. The `requires-sweep` waiver asserts one half (`universal` is a
 * non-public reason, so the route must carry a session); the throttle bucket is
 * here, because `universal` covers sixty routes and only this one runs a model.
 */

import 'reflect-metadata';

import { describe, expect, it } from 'vitest';
import { CONFIG_KEYS, DEFAULT_SEARCH_RANKING_SCALES } from '@jeiger/contracts';

import { AdminSearchController } from '../../../src/modules/search/admin-search.controller.js';
import { PERMISSIONS_KEY } from '../../../src/modules/config/rbac/roles.guard.js';
import type { AuditService } from '../../../src/modules/config/audit.service.js';
import type { ConfigStore } from '../../../src/modules/config/config-store.service.js';
import { ConfigValueUnavailableError } from '../../../src/modules/config/config-store.types.js';
import type { QueueService } from '../../../src/infra/queue/queue.service.js';
import type { SearchAnalyticsService } from '../../../src/modules/search/analytics/search-analytics.service.js';
import type { FeaturedSlotService } from '../../../src/modules/search/featured/featured-slot.service.js';
import { AiThrottle } from '../../../src/security/throttle-buckets.js';
import { IS_PUBLIC_KEY } from '../../../src/common/decorators/public.decorator.js';
import { SearchController, shapeQuery } from '../../../src/modules/search/search.controller.js';
import type { SearchQueryDto } from '../../../src/modules/search/dto/search.dto.js';
import { ACTOR } from './support/fakes.js';

const dto = (over: Partial<SearchQueryDto> = {}): SearchQueryDto => over as SearchQueryDto;

describe('shapeQuery', () => {
  it('pairs latitude and longitude into a point, and needs both', () => {
    expect(shapeQuery(dto({ lat: 51.5, lon: -0.12 })).near).toEqual({
      latitude: 51.5,
      longitude: -0.12,
    });
    // Half a point is not a point; the query is a valid filter-only browse.
    expect(shapeQuery(dto({ lat: 51.5 }))).not.toHaveProperty('near');
  });

  it('needs all four edges for a viewport', () => {
    expect(shapeQuery(dto({ north: 52, south: 51, east: 0, west: -1 })).bounds).toEqual({
      north: 52,
      south: 51,
      east: 0,
      west: -1,
    });
    expect(shapeQuery(dto({ north: 52, south: 51 }))).not.toHaveProperty('bounds');
  });

  it('reads "false" as false', () => {
    // `@Type(() => Boolean)` maps `Boolean('false')` to `true`, so
    // `?openNow=false` would mean "open now" — which is why the DTO declares a
    // two-value string enum instead.
    expect(shapeQuery(dto({ openNow: 'false' })).openNow).toBe(false);
    expect(shapeQuery(dto({ openNow: 'true' })).openNow).toBe(true);
    expect(shapeQuery(dto({ venueCapable: 'false' })).venueCapable).toBe(false);
    expect(shapeQuery(dto({ hasMedia: 'false' })).hasMedia).toBe(false);
  });

  it('omits an absent field rather than setting it to undefined', () => {
    // `SearchQuerySchema` is `.strict()` and its refinements distinguish
    // "absent" from "present and undefined".
    const shaped = shapeQuery(dto({ q: 'coffee' }));

    expect(Object.keys(shaped)).toEqual(['q']);
    expect('openNow' in shaped).toBe(false);
  });

  it('leaves the attribute parameters to the service', () => {
    // They can only be read once the catalogue says what kind each one is.
    expect(shapeQuery(dto({ attr: ['wifi:true'] }))).not.toHaveProperty('attributes');
  });

  it('carries every filter the DTO accepts', () => {
    // A field added to the DTO and forgotten here is a filter a caller can send
    // and nothing applies.
    const shaped = shapeQuery(
      dto({
        q: 'coffee',
        types: ['business'],
        categoryIds: ['c1'],
        topicIds: ['t1'],
        locationId: 'loc-1',
        radiusKm: 5,
        priceLevels: [1],
        minRating: 4,
        badges: ['verified'],
        dateFrom: '2026-09-10T00:00:00Z',
        dateTo: '2026-09-11T00:00:00Z',
        formats: ['online'],
        timesOfDay: ['evening'],
        sort: 'newest',
        cursor: 'abc',
        limit: 10,
      }),
    );

    expect(Object.keys(shaped).toSorted()).toEqual(
      [
        'badges',
        'categoryIds',
        'cursor',
        'dateFrom',
        'dateTo',
        'formats',
        'limit',
        'locationId',
        'minRating',
        'priceLevels',
        'q',
        'radiusKm',
        'sort',
        'timesOfDay',
        'topicIds',
        'types',
      ].toSorted(),
    );
  });
});

/** The permission a handler declares, as `RolesGuard` reads it. */
const permissionOn = (handler: keyof AdminSearchController): unknown =>
  Reflect.getMetadata(PERMISSIONS_KEY, AdminSearchController.prototype[handler] as object);

describe('AdminSearchController', () => {
  it('gates every read on `permission.search.read`', () => {
    // Non-mutating, so the Read-only Auditor and the Analytics role hold it by
    // derivation.
    for (const handler of ['settings', 'listSlots', 'searchAnalytics'] as const) {
      expect(permissionOn(handler)).toEqual(['permission.search.read']);
    }
  });

  it('gates every write on `permission.search.edit`', () => {
    for (const handler of [
      'updateSettings',
      'createSlot',
      'updateSlot',
      'deleteSlot',
      'reindex',
    ] as const) {
      expect(permissionOn(handler)).toEqual(['permission.search.edit']);
    }
  });

  it('audits a rebuild before enqueuing it, and returns the job id', async () => {
    // The opposite order would leave a rebuild running with nothing saying who
    // asked for it.
    const order: string[] = [];
    const controller = new AdminSearchController(
      {} as unknown as ConfigStore,
      {} as unknown as FeaturedSlotService,
      {} as unknown as SearchAnalyticsService,
      {
        add: async () => {
          order.push('enqueue');
          return { id: 'job-1' };
        },
      } as unknown as QueueService,
      {
        record: async () => {
          order.push('audit');
        },
      } as unknown as AuditService,
    );

    const accepted = await controller.reindex({ id: ACTOR } as never, {
      indexes: ['business'],
      reason: 'synonyms changed',
    });

    expect(order).toEqual(['audit', 'enqueue']);
    expect(accepted).toEqual({ jobId: 'job-1', indexes: ['business'] });
  });

  it('refuses a settings write that names nothing', async () => {
    const controller = new AdminSearchController(
      {} as unknown as ConfigStore,
      {} as unknown as FeaturedSlotService,
      {} as unknown as SearchAnalyticsService,
      {} as unknown as QueueService,
      {} as unknown as AuditService,
    );

    await expect(controller.updateSettings({ id: ACTOR } as never, {})).rejects.toThrow(
      /at least one setting/iu,
    );
  });

  it('writes each named setting through the config module', async () => {
    // One writer to `config`, so one audit action — the argument
    // `AdminProductsController` records about image policies.
    const written: string[] = [];
    const controller = new AdminSearchController(
      {
        set: async (key: string) => {
          written.push(key);
          return { before: undefined };
        },
        get: async () => ({}),
      } as unknown as ConfigStore,
      {} as unknown as FeaturedSlotService,
      {} as unknown as SearchAnalyticsService,
      {} as unknown as QueueService,
      {} as unknown as AuditService,
    );

    await controller.updateSettings({ id: ACTOR } as never, {
      synonyms: ['tea, chai'],
      featuredSlotsMax: 5,
    });

    expect(written).toEqual(['search.synonyms', 'search.featured_slots_max']);
  });

  it('answers `rankingWeights: null` rather than 500ing when nobody has set them', async () => {
    // P83c. `ranking.weights` is in `CONFIG_KEYS_WITHOUT_DEFAULT`, so
    // `ConfigStore.get` throws for it on every fresh deployment. A Discovery
    // console that could not open until an administrator had set a ranking
    // would be a screen nobody could reach to set one — the posture
    // `AdminAdsController` takes for `ads.weights`, which has the same shape.
    const controller = new AdminSearchController(
      {
        get: async (key: string) => {
          if (key === 'ranking.weights') throw new ConfigValueUnavailableError(key);
          return CONFIG_KEYS.find((entry) => entry.key === key)?.default ?? {};
        },
      } as unknown as ConfigStore,
      {} as unknown as FeaturedSlotService,
      {} as unknown as SearchAnalyticsService,
      {} as unknown as QueueService,
      {} as unknown as AuditService,
    );

    const settings = await controller.settings();

    // `null` is not "every term at zero": one is the shipped state and the
    // other is a decision somebody made, and a console has to render the
    // difference.
    expect(settings.rankingWeights).toBeNull();
    expect(settings.rankingScales).toEqual(DEFAULT_SEARCH_RANKING_SCALES);
  });

  it('writes the ranking through the config module like every other setting', async () => {
    const written: string[] = [];
    const controller = new AdminSearchController(
      {
        set: async (key: string) => {
          written.push(key);
          return { before: undefined };
        },
        get: async () => ({}),
      } as unknown as ConfigStore,
      {} as unknown as FeaturedSlotService,
      {} as unknown as SearchAnalyticsService,
      {} as unknown as QueueService,
      {} as unknown as AuditService,
    );

    await controller.updateSettings({ id: ACTOR } as never, {
      rankingWeights: {
        location: 1,
        interest: 2,
        date: 0,
        popularity: 3,
        quality: 4,
        sponsorship: 0,
      },
      rankingScales: { ...DEFAULT_SEARCH_RANKING_SCALES },
    });

    expect(written).toEqual(['ranking.weights', 'ranking.scales']);
  });

  it('refuses an analytics range that runs backwards', async () => {
    const controller = new AdminSearchController(
      {} as unknown as ConfigStore,
      {} as unknown as FeaturedSlotService,
      {} as unknown as SearchAnalyticsService,
      {} as unknown as QueueService,
      {} as unknown as AuditService,
    );

    await expect(
      controller.searchAnalytics({ from: '2026-09-10', to: '2026-09-01' }),
    ).rejects.toThrow(/on or before/iu);
  });
});

/*
 * ---------------------------------------------------------------------------
 * P83b · what bounds `POST /search/voice`
 * ---------------------------------------------------------------------------
 */

/** Every metadata key a decorator wrote onto a handler. */
const metadataOf = (handler: object): Record<string, unknown> =>
  Object.fromEntries(
    Reflect.getMetadataKeys(handler).map((key: string) => [key, Reflect.getMetadata(key, handler)]),
  );

describe('SearchController.voiceSearch', () => {
  const voice = SearchController.prototype.voiceSearch;

  it('is the one route on this controller that needs a session', () => {
    /*
     * The `requires-sweep` waiver asserts this too — `universal` is a
     * non-public reason — but it is worth saying here as well, because the
     * reason is unusual: a transcription is a per-call vendor charge on a
     * recording nothing can cache, so an anonymous route would be a money
     * faucet with no account to rate-limit.
     */
    expect(Reflect.getMetadata(IS_PUBLIC_KEY, voice)).toBeUndefined();

    // …and the rest of the controller is public, which is `SRCH-1`'s promise
    // that the directory is searchable logged-out.
    for (const handler of [
      SearchController.prototype.searchAll,
      SearchController.prototype.filters,
      SearchController.prototype.suggest,
      SearchController.prototype.trending,
    ]) {
      expect(Reflect.getMetadata(IS_PUBLIC_KEY, handler)).toBe(true);
    }
  });

  it('carries the bucket sized for a vendor bill, which the sweep cannot assert', () => {
    /*
     * `universal` waives sixty routes and only this one runs a model, so the
     * sweep's own assertion ("not `@Public()`") cannot cover the throttle. This
     * is the other half of what the README claims bounds the route.
     *
     * Compared against `@AiThrottle()`'s own metadata rather than a hard-coded
     * key, so an internal rename in `@nestjs/throttler` is a real failure
     * rather than a test that quietly stops checking — `throttle-buckets.test.ts`
     * makes the same argument.
     */
    class Reference {
      @AiThrottle()
      handler(): void {
        /* the decorator is the whole of the fixture */
      }
    }

    expect(metadataOf(voice)).toMatchObject(metadataOf(Reference.prototype.handler));
  });
});
