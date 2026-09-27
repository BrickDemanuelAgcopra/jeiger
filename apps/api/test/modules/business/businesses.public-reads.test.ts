/**
 * `BusinessesController` — the public reads `businesses.controller.test.ts`
 * does not walk: every venue-search criterion forwarded only when present, the
 * posts read that is an **empty page** (not a 403) with `business_posts` off,
 * a portfolio hidden when the listing no longer holds the upgrade, and a
 * listing that is not public reading as a 404 on each of them.
 */

import { NotFoundException } from '@nestjs/common';
import { describe, expect, it } from 'vitest';

import { BusinessesController } from '../../../src/modules/business/businesses.controller.js';
import { BUSINESS, businessRow } from './support/fakes.js';

const T = new Date('2026-05-01T00:00:00Z');

function controller(options: {
  status?: string;
  flag?: boolean;
  portfolio?: boolean;
  searched?: unknown[];
  listed?: unknown[];
}) {
  const row = businessRow({ status: (options.status ?? 'published') as never });
  return new BusinessesController(
    {
      getByIdOrSlug: async (idOrSlug: string) => {
        if (idOrSlug === 'missing') throw new Error('No such business.');
        return row;
      },
    } as never,
    {} as never,
    {
      search: async (query: unknown) => {
        options.searched?.push(query);
        return { items: [], hasMore: false };
      },
    } as never,
    {} as never,
    {
      upgradesFor: async () => ({
        branding: false,
        highlights: false,
        verifiedLicense: false,
        portfolio: options.portfolio ?? true,
      }),
    } as never,
    {
      flagOn: async () => options.flag ?? true,
      listPublic: async (...args: unknown[]) => {
        options.listed?.push(args);
        return {
          items: [
            {
              id: 'p',
              businessId: BUSINESS,
              kind: 'update',
              title: 'Open late',
              body: null,
              mediaIds: [],
              cta: null,
              productId: null,
              publishedAt: T,
              expiresAt: null,
            },
          ],
          total: 1,
        };
      },
    } as never,
    {
      listFor: async () => [
        {
          album: {
            id: 'a',
            businessId: BUSINESS,
            status: 'published',
            title: 'Work',
            description: null,
            costMinMinor: null,
            costMaxMinor: '900',
            costCurrency: 'GBP',
            timelineDays: 2,
            cta: null,
            labels: [],
            position: 0,
            createdAt: T,
            updatedAt: T,
          },
          items: [],
        },
      ],
    } as never,
    {} as never,
  );
}

describe('venue search', () => {
  it('forwards only the criteria a caller sent, and a centre only with both coordinates', async () => {
    const searched: unknown[] = [];
    const c = controller({ searched });
    await c.searchVenues({});
    await c.searchVenues({ lat: 51.5 });
    await c.searchVenues({
      q: 'loft',
      lat: 51.5,
      lon: -0.1,
      radiusKm: 3,
      minCapacity: 20,
      categoryId: 'venues',
      limit: 5,
      startsAt: '2026-06-01T18:00:00Z',
      durationMin: 120,
      partySize: 12,
    });
    expect(searched).toEqual([
      {},
      {},
      {
        q: 'loft',
        near: { latitude: 51.5, longitude: -0.1 },
        radiusKm: 3,
        minCapacity: 20,
        categoryId: 'venues',
        limit: 5,
        startsAt: '2026-06-01T18:00:00Z',
        durationMin: 120,
        partySize: 12,
      },
    ]);
  });
});

describe('posts', () => {
  it('answers an empty page with the flag off, and the live posts with it on', async () => {
    expect(
      await controller({ flag: false }).listPosts({ idOrSlug: 'joes-bakery' }, {}, {}),
    ).toEqual({
      items: [],
      total: 0,
    });

    const listed: unknown[] = [];
    const page = await controller({ listed }).listPosts(
      { idOrSlug: 'joes-bakery' },
      {},
      { limit: 5, offset: 10 },
    );
    expect(page.items[0]).toMatchObject({ id: 'p', publishedAt: T.toISOString() });
    expect(listed[0]).toEqual([BUSINESS, { limit: 5, offset: 10 }]);

    const defaults: unknown[] = [];
    await controller({ listed: defaults }).listPosts({ idOrSlug: 'joes-bakery' }, {}, {});
    expect(defaults[0]).toEqual([BUSINESS, { limit: 20, offset: 0 }]);
  });

  it('404s a listing that is missing or not public', async () => {
    await expect(controller({}).listPosts({ idOrSlug: 'missing' }, {}, {})).rejects.toBeInstanceOf(
      NotFoundException,
    );
    await expect(
      controller({ status: 'draft' }).listPosts({ idOrSlug: 'joes-bakery' }, {}, {}),
    ).rejects.toBeInstanceOf(NotFoundException);
  });
});

describe('portfolio', () => {
  it('hides a portfolio the listing no longer holds the upgrade for', async () => {
    expect(await controller({ portfolio: false }).portfolioAlbums({ idOrSlug: 'x' })).toEqual({
      items: [],
    });
    const shown = await controller({}).portfolioAlbums({ idOrSlug: 'x' });
    expect(shown.items[0]).toMatchObject({ id: 'a', costMaxMinor: 900, costMinMinor: null });
  });
});
