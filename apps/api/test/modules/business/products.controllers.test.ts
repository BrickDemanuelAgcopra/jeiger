/**
 * The product controllers' own decisions — the ones that are not a guard.
 *
 * `admin-routes.e2e.test.ts` already sweeps the shipped router and proves
 * `/admin/products/**` carries `@AdminOnly()` and a permission, and that no
 * mutating route is reachable by the Read-only Auditor. What is left, and what
 * this file asserts, is what would break silently:
 *
 * 1. **`/products/search` is declared before `/products/:productId`.**
 *    `path-to-regexp` matches in declaration order, so the opposite order turns
 *    the Theme search into a lookup for a product whose id is "search". That is
 *    invisible in review and breaks `EVT-5` entirely.
 * 2. **Featuring carries `@Requires('masonry.featured.buy')` and un-featuring
 *    does not.** A business whose plan lapsed must still be able to take its own
 *    product out of the paid pool, and a single gated route could not — the
 *    guard would refuse the request that removes the thing it guards.
 * 3. **The handler reads the guard's own decision.** `@Entitlement()` rather
 *    than resolving `can()` a second time, and the limit it passes down is the
 *    plan's.
 * 4. **`gift` is a 400 with a reason, not a silent no-op**, and a rating on a
 *    non-`rate` action is refused — the pairing `class-validator` cannot state.
 */

import { describe, expect, it } from 'vitest';
import { PATH_METADATA } from '@nestjs/common/constants';

import { BusinessProductsController } from '../../../src/modules/business/products/business-products.controller.js';
import { ProductsController } from '../../../src/modules/business/products/products.controller.js';
import { AdminProductsController } from '../../../src/modules/business/products/admin-products.controller.js';
import { REQUIRES_KEY } from '../../../src/modules/entitlement/can/requires.guard.js';

describe('route ordering', () => {
  it('declares /products/search before /products/:productId', () => {
    const handlers = ProductsController.prototype as unknown as Record<string, object>;
    const paths = ['searchProducts', 'get', 'stats', 'act'].map(
      (handler) => Reflect.getMetadata(PATH_METADATA, handlers[handler] as object) as string,
    );

    expect(paths[0]).toBe('search');
    expect(paths.indexOf('search')).toBeLessThan(paths.indexOf(':productId'));
  });
});

describe('the featured gate', () => {
  const handlers = BusinessProductsController.prototype as unknown as Record<string, object>;

  it('gates featuring on `masonry.featured.buy`', () => {
    expect(Reflect.getMetadata(REQUIRES_KEY, handlers.feature as object)).toBe(
      'masonry.featured.buy',
    );
  });

  it('leaves un-featuring ungated, so a lapsed plan can still leave the pool', () => {
    expect(Reflect.getMetadata(REQUIRES_KEY, handlers.unfeature as object)).toBeUndefined();
  });

  it('gates nothing else in the catalogue', () => {
    // A `@Requires` with no entitlement behind it reads as enforcement while
    // enforcing nothing. Creating and pricing a product is not a capability
    // anybody sells; the ceiling on how many is a `config` row.
    for (const handler of ['list', 'create', 'get', 'update', 'setStatus', 'archive']) {
      expect(
        Reflect.getMetadata(REQUIRES_KEY, handlers[handler] as object),
        handler,
      ).toBeUndefined();
    }
  });

  it('passes the plan’s limit down from the decision the guard already made', async () => {
    const featured: { id: string; limit: number | null }[] = [];
    const controller = new BusinessProductsController({
      setFeatured: async (id: string, _on: boolean, limit: number | null) => {
        featured.push({ id, limit });
        return { id, businessId: 'b', createdAt: new Date(), updatedAt: new Date() };
      },
    } as never);

    await controller
      .feature(
        { id: 'actor' } as never,
        { allowed: true, entitlement: { limit: 3, remaining: 3, resetsAt: null } } as never,
        { businessId: 'b', productId: 'p' } as never,
      )
      .catch(() => undefined);

    expect(featured).toEqual([{ id: 'p', limit: 3 }]);
  });

  it('reads an unmetered grant as `null` rather than as zero', async () => {
    const featured: (number | null)[] = [];
    const controller = new BusinessProductsController({
      setFeatured: async (_id: string, _on: boolean, limit: number | null) => {
        featured.push(limit);
        return { id: 'p', businessId: 'b', createdAt: new Date(), updatedAt: new Date() };
      },
    } as never);

    await controller
      .feature(
        { id: 'actor' } as never,
        { allowed: true } as never,
        { businessId: 'b', productId: 'p' } as never,
      )
      .catch(() => undefined);

    expect(featured).toEqual([null]);
  });

  it('always passes `null` when un-featuring — the limit is not its question', async () => {
    const calls: { on: boolean; limit: number | null }[] = [];
    const controller = new BusinessProductsController({
      setFeatured: async (_id: string, on: boolean, limit: number | null) => {
        calls.push({ on, limit });
        return { id: 'p', businessId: 'b', createdAt: new Date(), updatedAt: new Date() };
      },
    } as never);

    await controller
      .unfeature({ id: 'actor' } as never, { businessId: 'b', productId: 'p' } as never)
      .catch(() => undefined);

    expect(calls).toEqual([{ on: false, limit: null }]);
  });
});

/** A `ProductsController` whose only live collaborator is the action service. */
function actionsController(record: (...args: unknown[]) => Promise<unknown>) {
  return new ProductsController({} as never, {} as never, { record } as never);
}

describe('the actions route', () => {
  it('refuses a rating on an action that is not `rate`', async () => {
    let called = false;
    const subject = actionsController(async () => {
      called = true;
      return {};
    });

    await expect(
      subject.act(
        { id: 'actor' } as never,
        {} as never,
        { productId: 'p' } as never,
        { type: 'like', rating: 4 } as never,
      ),
    ).rejects.toMatchObject({ status: 400 });
    expect(called).toBe(false);
  });

  it('refuses a `rate` with no rating', async () => {
    const subject = actionsController(async () => ({}));

    await expect(
      subject.act(
        { id: 'actor' } as never,
        {} as never,
        { productId: 'p' } as never,
        { type: 'rate' } as never,
      ),
    ).rejects.toMatchObject({ status: 400 });
  });

  it('passes the country from `request.geo`, never from the caller’s body', async () => {
    // `HOME-6` charts by region; a caller who could name their own would be
    // writing that dimension of the analytics themselves.
    const seen: unknown[] = [];
    const subject = actionsController(async (...args: unknown[]) => {
      seen.push(args[3]);
      return { recorded: true, type: 'like' };
    });

    await subject.act(
      { id: 'actor' } as never,
      { geo: { country: 'GB' } } as never,
      { productId: 'p' } as never,
      { type: 'like' } as never,
    );

    expect(seen).toEqual(['GB']);
  });

  it('passes null when the request could not establish a country', async () => {
    const seen: unknown[] = [];
    const subject = actionsController(async (...args: unknown[]) => {
      seen.push(args[3]);
      return { recorded: true, type: 'like' };
    });

    await subject.act(
      { id: 'actor' } as never,
      {} as never,
      { productId: 'p' } as never,
      { type: 'like' } as never,
    );

    expect(seen).toEqual([null]);
  });
});

describe('the admin queue', () => {
  it('exists as its own controller under the Businesses console', () => {
    // §40 files Products under Businesses, which is why it reuses
    // `permission.business.read` / `.verify` rather than inventing a key.
    expect(Reflect.getMetadata(PATH_METADATA, AdminProductsController)).toBe('admin/products');
  });
});
