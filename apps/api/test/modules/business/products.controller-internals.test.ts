/**
 * `ProductsController` and `AdminProductsController` below the guards —
 * `HOME-6`, `BIZ-3`, feature map §6, §40.
 *
 * `products.controllers.test.ts` covers the two decisions that are *metadata*:
 * route ordering and which handler carries `@Requires`. This file covers the
 * three that are behaviour, and that nothing else reaches:
 *
 * 1. **Seven optional search filters, each absent rather than `undefined`.**
 *    `ProductSearchQuery` is fixed in `@jeiger/contracts` precisely so P21 could
 *    move the query from Postgres to OpenSearch without touching this caller —
 *    which only holds if the caller sends exactly the fields it was given.
 * 2. **`translate()`'s whole mapping.** Twelve reasons across two error types
 *    collapse into four statuses, and two of them are deliberately not the
 *    obvious one: a spent featured ceiling is a **403 with `reason: 'plan'`**,
 *    because it is an entitlement refusal a client renders an upgrade prompt
 *    from, and a spent like allowance is a **429 carrying
 *    `reason: 'rate_limited'`** rather than a `ThrottlerException`, which
 *    belongs to a different limit entirely.
 * 3. **The moderation decision's note rule.** A note is stored on an approval
 *    as `null` and on a rejection as what the moderator wrote — so approving a
 *    product does not leave the last rejection's reason on the row for its owner
 *    to keep reading.
 */

import {
  BadRequestException,
  ForbiddenException,
  HttpException,
  NotFoundException,
} from '@nestjs/common';
import { describe, expect, it } from 'vitest';

import type { Principal } from '../../../src/modules/identity/identity.types.js';

import { AdminProductsController } from '../../../src/modules/business/products/admin-products.controller.js';
import { ProductActionRejectedError } from '../../../src/modules/business/products/product-action.service.js';
import { ProductRejectedError } from '../../../src/modules/business/products/product.service.js';
import { ProductsController } from '../../../src/modules/business/products/products.controller.js';

/** The operator taking every action below. A `Principal`, because the
 *  assertions read `ACTOR.id` — what `as never` would make unreadable. */
const ACTOR = { id: 'a0000000-0000-4000-8000-00000000000a' } as unknown as Principal;

const productRow = (over: Record<string, unknown> = {}): Record<string, unknown> => ({
  id: 'p1',
  businessId: 'b1',
  slug: 'flat-white',
  name: 'Flat white',
  description: null,
  priceMinor: '350',
  currency: 'EUR',
  categoryId: null,
  tags: [],
  images: [],
  stockStatus: 'in_stock',
  url: null,
  featured: false,
  status: 'live',
  moderationNote: null,
  createdAt: new Date('2026-01-01T00:00:00.000Z'),
  updatedAt: new Date('2026-01-02T00:00:00.000Z'),
  ...over,
});

const publicController = (parts: {
  products?: Record<string, unknown>;
  search?: Record<string, unknown>;
  actions?: Record<string, unknown>;
}): ProductsController =>
  new ProductsController(
    (parts.products ?? {}) as never,
    (parts.search ?? {}) as never,
    // `GET :productId` adds the people counts (TASK-181); the reads here are about the product.
    {
      viewFor: async () => ({ likeCount: 0, wishlistCount: 0, ratingScaleMax: 5 }),
      ...parts.actions,
    } as never,
  );

describe('the public product search', () => {
  it('sends nothing the caller did not ask for', async () => {
    const calls: unknown[] = [];
    const controller = publicController({
      search: {
        search: async (query: unknown) => {
          calls.push(query);
          return { items: [], total: 0 };
        },
      },
    });

    await controller.searchProducts({} as never);

    // Not `{ q: undefined, … }`: the contract type is exact, and a key present
    // with an undefined value is a different thing from an absent one.
    expect(calls[0]).toEqual({});
  });

  it('passes every filter, including the two booleans and the zero offset', async () => {
    const calls: unknown[] = [];
    const controller = publicController({
      search: {
        search: async (query: unknown) => {
          calls.push(query);
          return { items: [], total: 0 };
        },
      },
    });

    await controller.searchProducts({
      q: 'flat white',
      businessId: 'b1',
      categoryId: 'c1',
      tags: ['coffee'],
      featuredOnly: false,
      limit: 10,
      offset: 0,
    } as never);

    expect(calls[0]).toEqual({
      q: 'flat white',
      businessId: 'b1',
      categoryId: 'c1',
      tags: ['coffee'],
      featuredOnly: false,
      limit: 10,
      offset: 0,
    });
  });
});

describe('the public product read', () => {
  it('projects the row and converts the minor-unit string to a number', async () => {
    const controller = publicController({
      products: { getPublic: async () => productRow() },
    });

    const product = await controller.get({} as never, { productId: 'p1' } as never);

    expect(product).toMatchObject({
      id: 'p1',
      priceMinor: 350,
      createdAt: '2026-01-01T00:00:00.000Z',
      updatedAt: '2026-01-02T00:00:00.000Z',
    });
  });

  it('checks the product is public before reading its stats', async () => {
    const order: string[] = [];
    const controller = publicController({
      products: {
        getPublic: async () => {
          order.push('getPublic');
          return productRow();
        },
        statsFor: async () => {
          order.push('statsFor');
          return { likes: 1 };
        },
      },
    });

    await controller.stats({ productId: 'p1' } as never);

    // The other order would answer engagement numbers for a draft or rejected
    // product, which is the one thing this route must not do.
    expect(order).toEqual(['getPublic', 'statsFor']);
  });

  it('never reaches the stats query for a product that is not live', async () => {
    let statsCalled = false;
    const controller = publicController({
      products: {
        getPublic: async () => {
          throw new ProductRejectedError('not_found', 'No such product.');
        },
        statsFor: async () => {
          statsCalled = true;
          return {};
        },
      },
    });

    await expect(controller.stats({ productId: 'p1' } as never)).rejects.toBeInstanceOf(
      NotFoundException,
    );
    expect(statsCalled).toBe(false);
  });
});

describe('recording a card action', () => {
  it('passes the parsed action, the principal and the edge country', async () => {
    const calls: unknown[][] = [];
    const controller = publicController({
      actions: {
        record: async (...args: unknown[]) => {
          calls.push(args);
          return { recorded: true };
        },
      },
    });

    await controller.act(
      ACTOR,
      { geo: { country: 'PT' } } as never,
      { productId: 'p1' } as never,
      {
        type: 'rate',
        rating: 4,
      } as never,
    );

    expect(calls[0]).toEqual(['p1', { type: 'rate', rating: 4 }, ACTOR, 'PT']);
  });

  it('passes null when the edge gave no country, and for a request with no geo at all', async () => {
    const countries: unknown[] = [];
    const controller = publicController({
      actions: {
        record: async (...args: unknown[]) => {
          countries.push(args[3]);
          return { recorded: true };
        },
      },
    });

    await controller.act(
      ACTOR,
      {} as never,
      { productId: 'p1' } as never,
      {
        type: 'like',
      } as never,
    );
    await controller.act(
      ACTOR,
      { geo: {} } as never,
      { productId: 'p1' } as never,
      {
        type: 'like',
      } as never,
    );

    // A caller must never be able to name their own region — `HOME-6` reports by
    // it — so an unknown country is `null` rather than a default.
    expect(countries).toEqual([null, null]);
  });

  it('drops an absent rating rather than sending `rating: undefined`', async () => {
    const calls: unknown[][] = [];
    const controller = publicController({
      actions: {
        record: async (...args: unknown[]) => {
          calls.push(args);
          return { recorded: true };
        },
      },
    });

    await controller.act(
      ACTOR,
      {} as never,
      { productId: 'p1' } as never,
      {
        type: 'share',
      } as never,
    );

    expect(calls[0]?.[1]).toEqual({ type: 'share' });
  });

  it('refuses a rating on an action that does not take one, before recording anything', async () => {
    let recorded = false;
    const controller = publicController({
      actions: {
        record: async () => {
          recorded = true;
          return { recorded: true };
        },
      },
    });

    await expect(
      controller.act(
        ACTOR,
        {} as never,
        { productId: 'p1' } as never,
        {
          type: 'like',
          rating: 5,
        } as never,
      ),
    ).rejects.toBeInstanceOf(BadRequestException);
    expect(recorded).toBe(false);
  });

  it('refuses a rate action with no rating', async () => {
    const controller = publicController({ actions: { record: async () => ({ recorded: true }) } });

    await expect(
      controller.act(
        ACTOR,
        {} as never,
        { productId: 'p1' } as never,
        {
          type: 'rate',
        } as never,
      ),
    ).rejects.toThrow(/A rate action carries a rating/);
  });
});

describe('translate()', () => {
  const run = async (error: Error): Promise<unknown> =>
    publicController({
      products: {
        getPublic: async () => {
          throw error;
        },
      },
    }).get({} as never, { productId: 'p1' } as never);

  it('maps a missing product to 404', async () => {
    await expect(run(new ProductRejectedError('not_found', 'gone'))).rejects.toBeInstanceOf(
      NotFoundException,
    );
  });

  it('maps a spent featured ceiling to a 403 carrying reason `plan`', async () => {
    // Not a 400. This is step 5 of the PDD §6 pipeline answering, and the client
    // renders it as an upgrade prompt — which it cannot do from a 400.
    await expect(
      run(new ProductRejectedError('too_many_featured', 'Your plan features 3 at a time.')),
    ).rejects.toMatchObject({
      status: 403,
      response: { reason: 'plan', message: 'Your plan features 3 at a time.' },
    });
    await expect(run(new ProductRejectedError('too_many_featured', 'nope'))).rejects.toBeInstanceOf(
      ForbiddenException,
    );
  });

  it('maps every other product refusal to 400', async () => {
    await Promise.all(
      (
        [
          'slug_taken',
          'too_long',
          'too_many',
          'unknown_image',
          'blocked_url',
          'not_active',
        ] as const
      ).map(async (reason) =>
        expect(run(new ProductRejectedError(reason, reason)), reason).rejects.toBeInstanceOf(
          BadRequestException,
        ),
      ),
    );
  });

  it('maps a spent like allowance to 429 with reason `rate_limited`', async () => {
    await expect(
      run(new ProductActionRejectedError('rate_limited', 'Come back tomorrow.')),
    ).rejects.toMatchObject({
      status: 429,
      response: { reason: 'rate_limited', message: 'Come back tomorrow.' },
    });
    await expect(run(new ProductActionRejectedError('rate_limited', 'x'))).rejects.toBeInstanceOf(
      HttpException,
    );
  });

  it('maps a missing action subject to 404 and the rest to 400', async () => {
    await expect(run(new ProductActionRejectedError('not_found', 'gone'))).rejects.toBeInstanceOf(
      NotFoundException,
    );
    await Promise.all(
      (['not_yet', 'no_url'] as const).map(async (reason) =>
        expect(run(new ProductActionRejectedError(reason, reason)), reason).rejects.toBeInstanceOf(
          BadRequestException,
        ),
      ),
    );
  });

  it('rethrows anything else untouched', async () => {
    const boom = new TypeError('not a function');
    await expect(run(boom)).rejects.toBe(boom);
  });
});

describe('the moderation queue', () => {
  interface AdminHarness {
    readonly controller: AdminProductsController;
    readonly audits: Record<string, unknown>[];
    readonly statusCalls: unknown[][];
  }

  const adminHarness = (products: Record<string, unknown>): AdminHarness => {
    const audits: Record<string, unknown>[] = [];
    const statusCalls: unknown[][] = [];
    const dataSource = {
      transaction: async <T>(fn: (manager: unknown) => Promise<T>): Promise<T> =>
        fn({ marker: 'manager' }),
    };

    return {
      controller: new AdminProductsController(
        dataSource as never,
        {
          setStatus: async (...args: unknown[]) => {
            statusCalls.push(args);
            const options = args[3] as { note: string | null };
            return productRow({ status: args[1], moderationNote: options.note });
          },
          ...products,
        } as never,
        {
          record: async (entry: Record<string, unknown>, manager: unknown) => {
            expect(manager).toEqual({ marker: 'manager' });
            audits.push(entry);
          },
        } as never,
      ),
      audits,
      statusCalls,
    };
  };

  it('defaults the page and omits absent filters', async () => {
    const calls: unknown[] = [];
    const { controller } = adminHarness({
      list: async (query: unknown) => {
        calls.push(query);
        return { items: [], total: 0 };
      },
    });

    await controller.list({} as never);

    expect(calls[0]).toEqual({ limit: 20, offset: 0 });
  });

  it('passes all five filters, renaming `q` to `query`', async () => {
    const calls: unknown[] = [];
    const { controller } = adminHarness({
      list: async (query: unknown) => {
        calls.push(query);
        return { items: [productRow()], total: 1 };
      },
    });

    const page = await controller.list({
      status: 'pending',
      businessId: 'b1',
      categoryId: 'c1',
      featured: false,
      q: 'flat',
      limit: 5,
      offset: 15,
    } as never);

    expect(calls[0]).toEqual({
      status: 'pending',
      businessId: 'b1',
      categoryId: 'c1',
      featured: false,
      query: 'flat',
      limit: 5,
      offset: 15,
    });
    expect(page.items[0]?.priceMinor).toBe(350);
  });

  it('reads one product in any status, and 404s through translate', async () => {
    const { controller } = adminHarness({ get: async () => productRow({ status: 'rejected' }) });
    expect((await controller.get({ productId: 'p1' } as never)).status).toBe('rejected');

    const { controller: missing } = adminHarness({
      get: async () => {
        throw new ProductRejectedError('not_found', 'gone');
      },
    });
    await expect(missing.get({ productId: 'p1' } as never)).rejects.toBeInstanceOf(
      NotFoundException,
    );
  });

  it('stores a rejection note and marks the decision as an admin’s', async () => {
    const { controller, statusCalls, audits } = adminHarness({
      get: async () => productRow({ status: 'pending' }),
    });

    const decided = await controller.decide(
      ACTOR,
      { productId: 'p1' } as never,
      {
        status: 'rejected',
        note: 'the image is somebody else’s photograph',
      } as never,
    );

    expect(statusCalls[0]?.slice(0, 3)).toEqual(['p1', 'rejected', ACTOR.id]);
    expect(statusCalls[0]?.[3]).toMatchObject({
      byAdmin: true,
      note: 'the image is somebody else’s photograph',
    });
    expect(decided.moderationNote).toBe('the image is somebody else’s photograph');
    expect(audits[0]).toMatchObject({
      actorId: ACTOR.id,
      entityId: 'p1',
      before: { status: 'pending', featured: false },
    });
  });

  it('clears the note on an approval, even when the body carries one', async () => {
    // Otherwise the last rejection's reason stays on the row, and the owner's
    // dashboard keeps telling them why a now-approved product was refused.
    const { controller, statusCalls } = adminHarness({
      get: async () => productRow({ status: 'pending', moderationNote: 'old reason' }),
    });

    const decided = await controller.decide(
      ACTOR,
      { productId: 'p1' } as never,
      {
        status: 'live',
        note: 'looks fine',
      } as never,
    );

    const options = statusCalls[0]?.[3] as { note: string | null } | undefined;
    expect(options?.note).toBeNull();
    expect(decided.moderationNote).toBeNull();
  });

  it('sends null when a rejection carries no note', async () => {
    const { controller, statusCalls } = adminHarness({
      get: async () => productRow({ status: 'pending' }),
    });

    await controller.decide(ACTOR, { productId: 'p1' } as never, { status: 'rejected' } as never);

    const options = statusCalls[0]?.[3] as { note: string | null } | undefined;
    expect(options?.note).toBeNull();
  });

  it('never opens a transaction for a product that is not there', async () => {
    let opened = false;
    const dataSource = {
      transaction: async <T>(fn: (manager: unknown) => Promise<T>): Promise<T> => {
        opened = true;
        return fn({});
      },
    };
    const controller = new AdminProductsController(
      dataSource as never,
      {
        get: async () => {
          throw new ProductRejectedError('not_found', 'gone');
        },
      } as never,
      { record: async () => undefined } as never,
    );

    await expect(
      controller.decide(ACTOR, { productId: 'p1' } as never, { status: 'live' } as never),
    ).rejects.toBeInstanceOf(NotFoundException);
    expect(opened).toBe(false);
  });
});
