/**
 * The two feed surfaces, at the controller (`HOME-1`, `HOME-7`, feature map §40).
 *
 * `admin-routes.e2e.test.ts` already sweeps the shipped router and asserts that
 * every `@AdminOnly()` route names a permission and that no mutating one is
 * reachable by the Read-only Auditor. What is left for here is the shape of
 * each surface — the decisions a sweep cannot see:
 *
 *  - the public feed takes a cursor, a limit and a category, and **nothing that
 *    could change its ranking**. Not a region, not a position, not a seed: a
 *    caller who could name one could read another region's feed, or enumerate
 *    orderings until their own products came out on top.
 *  - the flag refusal is a 403 carrying `reason: 'flag'`, exactly as a PDD §6
 *    step 1 denial does, because a client will meet it in normal operation
 *    while PDD §19 rolls the feed out.
 *  - a region may scope a regional rule and **may not** scope a platform-wide
 *    one, so nobody writes a `region:US` row for `feed.page_size` that resolves
 *    for one country and confuses whoever reads the table next.
 *  - every rule is written through `ConfigStore`, which is what audits it.
 */

import { describe, expect, it, vi } from 'vitest';
import { BadRequestException, ForbiddenException } from '@nestjs/common';
import { METHOD_METADATA, PATH_METADATA } from '@nestjs/common/constants';
import { validate } from 'class-validator';
import { plainToInstance } from 'class-transformer';

import { AdminFeedController } from '../../../src/modules/feed/admin-feed.controller.js';
import {
  CardActionsQueryDto,
  FeaturedProductsQueryDto,
  UpdateFeedRulesDto,
} from '../../../src/modules/feed/dto/admin-feed.dto.js';
import { MasonryQueryDto } from '../../../src/modules/feed/dto/feed.dto.js';
import { FeedRulesService } from '../../../src/modules/feed/feed-rules.service.js';
import { MasonryController } from '../../../src/modules/feed/masonry.controller.js';
import { FeedDisabledError } from '../../../src/modules/feed/masonry.service.js';
import { ADMIN_ONLY_KEY, PERMISSIONS_KEY } from '../../../src/modules/config/rbac/roles.guard.js';
import { IS_PUBLIC_KEY } from '../../../src/common/decorators/public.decorator.js';
import { fakeConfig } from '../business/support/fakes.js';
import { cardActionRow, FakeProductFeed } from './support/feed-fakes.js';

const PRINCIPAL = { id: 'aaaaaaaa-0000-4000-8000-000000000001' } as never;

/*
 * ---------------------------------------------------------------------------
 * The public feed
 * ---------------------------------------------------------------------------
 */

describe('MasonryController', () => {
  it('is public — a shop window does not require an account', () => {
    // `HOME-1` is the home page, and it is what a search engine and a
    // first-time visitor see.
    expect(Reflect.getMetadata(IS_PUBLIC_KEY, MasonryController.prototype.masonryFeed)).toBe(true);
  });

  it('is a GET on /feed/masonry', () => {
    expect(Reflect.getMetadata(PATH_METADATA, MasonryController)).toBe('feed');
    expect(Reflect.getMetadata(PATH_METADATA, MasonryController.prototype.masonryFeed)).toBe(
      'masonry',
    );
    // 0 is `RequestMethod.GET`.
    expect(Reflect.getMetadata(METHOD_METADATA, MasonryController.prototype.masonryFeed)).toBe(0);
  });

  it('answers the categories in use on a public GET /feed/masonry/categories (TASK-273)', async () => {
    const handler = MasonryController.prototype.masonryCategories;
    expect(Reflect.getMetadata(IS_PUBLIC_KEY, handler)).toBe(true);
    expect(Reflect.getMetadata(PATH_METADATA, handler)).toBe('masonry/categories');
    expect(Reflect.getMetadata(METHOD_METADATA, handler)).toBe(0);

    const categoriesInUse = vi.fn().mockResolvedValue(['c1', 'c2']);
    const controller = new MasonryController({ categoriesInUse } as never);
    await expect(controller.masonryCategories()).resolves.toEqual({ categoryIds: ['c1', 'c2'] });
  });

  it('translates the flag refusal into a 403 carrying reason `flag`', async () => {
    // Not a 404: a client meets this in normal operation while PDD §19 rolls
    // the feed 10% → 100%, and it has to tell "hidden" from "broken".
    const controller = new MasonryController({
      page: vi.fn().mockRejectedValue(new FeedDisabledError()),
    } as never);

    await expect(controller.masonryFeed({}, {} as MasonryQueryDto)).rejects.toMatchObject({
      status: 403,
      response: { reason: 'flag' },
    });
    await expect(controller.masonryFeed({}, {} as MasonryQueryDto)).rejects.toBeInstanceOf(
      ForbiddenException,
    );
  });

  it('passes an unrelated failure through rather than dressing it as a refusal', async () => {
    const controller = new MasonryController({
      page: vi.fn().mockRejectedValue(new Error('postgres is down')),
    } as never);

    await expect(controller.masonryFeed({}, {} as MasonryQueryDto)).rejects.toThrow(
      'postgres is down',
    );
  });

  it('reads the region from request.geo, never from the query', async () => {
    const page = vi.fn().mockResolvedValue({ items: [] });
    const controller = new MasonryController({ page } as never);

    await controller.masonryFeed(
      { geo: { country: 'GB', latitude: 51.5, longitude: -0.12 } },
      {} as MasonryQueryDto,
    );

    expect(page.mock.calls[0]?.[0]).toMatchObject({
      geo: { country: 'GB', latitude: 51.5, longitude: -0.12 },
    });
  });

  describe('the query', () => {
    it('accepts a cursor, a limit and a category', async () => {
      const dto = plainToInstance(MasonryQueryDto, {
        cursor: 'abc',
        limit: 20,
        categoryId: 'aaaaaaaa-0000-4000-8000-000000000002',
      });

      expect(await validate(dto)).toEqual([]);
    });

    it('refuses a limit above the platform ceiling', async () => {
      const dto = plainToInstance(MasonryQueryDto, { limit: 500 });

      expect((await validate(dto)).map((error) => error.property)).toEqual(['limit']);
    });

    it('carries no field that could change the ranking', () => {
      /*
       * The rule `entitlement-context.ts` states, applied to a *ranking* rather
       * than a gate. A caller who could name a region would read somebody
       * else's feed; one who could name a seed could enumerate orderings until
       * their own products came out on top, and paid placement is a thing
       * businesses buy.
       */
      const fields = Object.keys(
        plainToInstance(MasonryQueryDto, {
          cursor: 'a',
          limit: 1,
          categoryId: 'b',
          region: 'GB',
          seed: 'mine',
          latitude: 0,
          longitude: 0,
        }),
      );

      // `whitelist` strips them at the pipe; this asserts the DTO declares none
      // of them in the first place.
      for (const forbidden of ['region', 'seed', 'latitude', 'longitude']) {
        expect(MasonryQueryDto.prototype).not.toHaveProperty(forbidden);
      }
      expect(fields).toContain('cursor');
    });
  });
});

/*
 * ---------------------------------------------------------------------------
 * The admin console
 * ---------------------------------------------------------------------------
 */

/**
 * The console over a `ConfigStore` that records every write.
 *
 * The recording is the assertion: `ConfigStore.set` is what validates a value
 * against the catalogue and writes the `admin_audit` row in the same
 * transaction, so "which key, at which scope" is the whole of what this
 * controller decides.
 */
function adminConsole(overrides: { config?: Record<string, unknown> } = {}) {
  const config = fakeConfig(overrides.config ?? {}) as unknown as {
    get: (key: string) => Promise<unknown>;
    set: (key: string, value: unknown) => void;
  };
  const sets: { key: string; scope: string; value: unknown }[] = [];
  const store = {
    get: async (key: string) => config.get(key),
    set: async (key: string, scope: string, value: unknown) => {
      sets.push({ key, scope, value });
      config.set(key, value);
      return { before: undefined };
    },
  };
  const products = new FakeProductFeed();

  return {
    subject: new AdminFeedController(
      new FeedRulesService(store as never),
      store as never,
      products,
    ),
    sets,
    products,
  };
}

describe('AdminFeedController', () => {
  it('carries @AdminOnly and names a permission on every route', () => {
    // Belt and braces beside the router sweep, so a route added here without
    // one fails in this file too rather than only in the e2e boot.
    expect(Reflect.getMetadata(ADMIN_ONLY_KEY, AdminFeedController)).toBe(true);

    for (const handler of [
      AdminFeedController.prototype.rulesFor,
      AdminFeedController.prototype.updateRules,
      AdminFeedController.prototype.featuredProducts,
      AdminFeedController.prototype.cardActions,
    ]) {
      expect(Reflect.getMetadata(PERMISSIONS_KEY, handler)).toHaveLength(1);
    }
  });

  it('splits read from write, so the Read-only Auditor cannot tune the home page', () => {
    expect(Reflect.getMetadata(PERMISSIONS_KEY, AdminFeedController.prototype.rulesFor)).toEqual([
      'permission.feed.read',
    ]);
    expect(Reflect.getMetadata(PERMISSIONS_KEY, AdminFeedController.prototype.updateRules)).toEqual(
      ['permission.feed.edit'],
    );
    expect(
      Reflect.getMetadata(PERMISSIONS_KEY, AdminFeedController.prototype.featuredProducts),
    ).toEqual(['permission.feed.read']);
    expect(Reflect.getMetadata(PERMISSIONS_KEY, AdminFeedController.prototype.cardActions)).toEqual(
      ['permission.feed.read'],
    );
  });

  it('resolves all nine rules through the same service the feed reads', async () => {
    const { subject } = adminConsole();
    const rules = await subject.rulesFor({});

    expect(rules.weights).toEqual({
      featured: 1,
      freshness: 0,
      proximity: 0,
      imageQuality: 0,
      engagement: 0,
    });
    expect(rules.featuredRatio).toBe(6);
    expect(rules.columns).toEqual({ sm: 2, md: 3, lg: 4, xl: 5, colMinPx: 220, gapPx: 16 });
    // The console says how soon a change is visible rather than pretending it
    // is instant: cached orderings expire, they are not swept.
    expect(rules.takesEffectWithinSeconds).toBe(rules.orderCacheSeconds);
  });

  it('writes each named rule through ConfigStore, which is what audits it', async () => {
    const { subject, sets } = adminConsole();

    await subject.updateRules(PRINCIPAL, {}, { featuredRatio: 4, pageSize: 24 });

    expect(sets).toEqual([
      { key: 'masonry_featured_ratio', scope: 'global', value: 4 },
      { key: 'feed.page_size', scope: 'global', value: 24 },
    ]);
  });

  it('writes a regional rule at the region’s scope', async () => {
    const { subject, sets } = adminConsole();

    await subject.updateRules(
      PRINCIPAL,
      { region: 'US' },
      { weights: { featured: 2, freshness: 1, proximity: 1, imageQuality: 0, engagement: 0 } },
    );

    expect(sets[0]).toMatchObject({ key: 'feed.masonry_weights', scope: 'region:US' });
  });

  it('refuses to scope a platform-wide rule to a region', async () => {
    // Rather than writing a `region:US` row for `feed.page_size` that resolves
    // for one country and confuses whoever reads the table next.
    const { subject, sets } = adminConsole();

    await expect(
      subject.updateRules(PRINCIPAL, { region: 'US' }, { pageSize: 24 }),
    ).rejects.toBeInstanceOf(BadRequestException);
    expect(sets).toEqual([]);
  });

  it('refuses a region that is not a country code', async () => {
    const { subject } = adminConsole();

    await expect(subject.rulesFor({ region: 'not-a-country' })).rejects.toBeInstanceOf(
      BadRequestException,
    );
  });

  it('refuses a write that names nothing', async () => {
    const { subject } = adminConsole();

    await expect(subject.updateRules(PRINCIPAL, {}, {})).rejects.toBeInstanceOf(
      BadRequestException,
    );
  });

  it('offers no way to feature a product', () => {
    /*
     * Paid placement is `masonry.featured.buy`, checked against the owning
     * business's plan limit by `PUT /businesses/:id/products/:id/featured`. An
     * administrator flipping the column from this console would be the
     * placement with nothing paid — the argument `ProductWriteSchema` records
     * for leaving `featured` out of it.
     */
    const handlers = Object.getOwnPropertyNames(AdminFeedController.prototype);

    expect(handlers).toEqual([
      'constructor',
      'rulesFor',
      'updateRules',
      'featuredProducts',
      'cardActions',
    ]);
    expect(
      Reflect.getMetadata(METHOD_METADATA, AdminFeedController.prototype.featuredProducts),
    ).toBe(0);
  });

  describe('the write body', () => {
    it('validates a nested weights object rather than waving it through', async () => {
      // Without `@ValidateNested` + `@Type`, `class-transformer` hands the
      // validator a plain object and every constraint inside silently passes.
      const dto = plainToInstance(UpdateFeedRulesDto, {
        weights: { featured: -1, freshness: 0, proximity: 0, imageQuality: 0, engagement: 0 },
      });

      expect((await validate(dto)).map((error) => error.property)).toEqual(['weights']);
    });

    it('refuses a ratio of zero, which would be a division nobody meant', async () => {
      const dto = plainToInstance(UpdateFeedRulesDto, { featuredRatio: 0 });

      expect((await validate(dto)).map((error) => error.property)).toEqual(['featuredRatio']);
    });

    it('accepts a partial edit', async () => {
      const dto = plainToInstance(UpdateFeedRulesDto, { seedRotationHours: 12 });

      expect(await validate(dto)).toEqual([]);
    });
  });

  describe('featured products', () => {
    it('pages, and reports the total for the console’s pager', async () => {
      const { subject } = adminConsole();
      const dto = plainToInstance(FeaturedProductsQueryDto, { limit: 10, offset: 0 });

      expect(await validate(dto)).toEqual([]);
      await expect(subject.featuredProducts(dto)).resolves.toEqual({ items: [], total: 0 });
    });
  });

  /*
   * ------------------------------------------------- card actions (`HOME-6`)
   */

  describe('card actions', () => {
    it('sorts by likes when the query names nothing, and says which column it used', async () => {
      const { subject, products } = adminConsole();
      products.cardActionRows = [
        cardActionRow(1, { likes: 2, visits: 90 }),
        cardActionRow(2, { likes: 40, visits: 1 }),
      ];

      const report = await subject.cardActions({});

      // `sortedBy` is echoed rather than left to the caller's assumption: a
      // screen that displayed "top by likes" over a list ordered by something
      // else would be a caption that lies.
      expect(report.sortedBy).toBe('likes');
      expect(report.items.map((row) => row.likes)).toEqual([40, 2]);
    });

    it('orders by the counter the query names', async () => {
      const { subject, products } = adminConsole();
      products.cardActionRows = [
        cardActionRow(1, { likes: 2, visits: 90 }),
        cardActionRow(2, { likes: 40, visits: 1 }),
      ];

      const report = await subject.cardActions({ sortBy: 'visits' });

      expect(report.sortedBy).toBe('visits');
      expect(report.items.map((row) => row.visits)).toEqual([90, 1]);
    });

    it('carries every one of the seven counters in the totals', async () => {
      // A field dropped between the port and the response would show as a
      // permanently-zero counter, which reads as "nobody uses this" rather than
      // as a bug. Asserting the whole object is what catches that.
      const { subject, products } = adminConsole();
      products.cardActionRows = [
        cardActionRow(1, { likes: 3, wishlists: 2, rates: 1, shares: 5, visits: 8 }),
        cardActionRow(2, { likes: 4, createEvents: 6 }),
      ];

      const { totals } = await subject.cardActions({});

      expect(totals).toEqual({
        likes: 7,
        wishlists: 2,
        rates: 1,
        gifts: 0,
        createEvents: 6,
        shares: 5,
        visits: 8,
        products: 2,
      });
    });

    it('accepts only a catalogued counter as a sort column', async () => {
      // `sortBy` reaches an `ORDER BY`, which cannot be a bind parameter — so
      // the DTO is the first of the two guards and the source's lookup table is
      // the second.
      const bad = plainToInstance(CardActionsQueryDto, { sortBy: 'name' });
      expect((await validate(bad)).map((error) => error.property)).toEqual(['sortBy']);

      const good = plainToInstance(CardActionsQueryDto, { sortBy: 'wishlists', limit: 10 });
      expect(await validate(good)).toEqual([]);
    });

    it('answers zeros rather than nothing when no roll-up has run', async () => {
      // An empty platform is the normal state of a fresh deployment, and a
      // console that rendered an error there would send somebody to Slack.
      const { subject } = adminConsole();

      const report = await subject.cardActions({});

      expect(report.items).toEqual([]);
      expect(report.totals.products).toBe(0);
    });
  });
});
