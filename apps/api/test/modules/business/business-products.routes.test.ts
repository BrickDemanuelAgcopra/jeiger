/**
 * `BusinessProductsController` — each dashboard route's call and mapping.
 *
 * `products.controllers.test.ts` covers the metadata and the featured limit;
 * this file walks the remaining handlers: the list's optional filters spread
 * only when present, the stats route checking the product exists first, and a
 * `ProductRejectedError` translated to the HTTP status its reason implies.
 */

import { NotFoundException } from '@nestjs/common';
import { describe, expect, it } from 'vitest';

import { BusinessProductsController } from '../../../src/modules/business/products/business-products.controller.js';
import { ProductRejectedError } from '../../../src/modules/business/products/product.service.js';
import type { Principal } from '../../../src/modules/identity/identity.types.js';
import { BUSINESS, OWNER } from './support/fakes.js';
import { PRODUCT, productRow } from './support/product-fakes.js';

const principal = { id: OWNER } as Principal;
const params = { businessId: BUSINESS, productId: PRODUCT };

function controller(overrides: Record<string, unknown> = {}) {
  const calls: { method: string; args: unknown[] }[] = [];
  const answer =
    (method: string, value: unknown) =>
    async (...args: unknown[]) => {
      calls.push({ method, args });
      return value;
    };
  const service = {
    list: answer('list', { items: [productRow()], total: 1 }),
    create: answer('create', productRow()),
    get: answer('get', productRow()),
    statsFor: answer('statsFor', { productId: PRODUCT, likes: 1 }),
    update: answer('update', productRow({ name: 'Renamed' })),
    setStatus: answer('setStatus', productRow({ status: 'archived' })),
    ...overrides,
  };
  return { calls, controller: new BusinessProductsController(service as never) };
}

describe('BusinessProductsController routes', () => {
  it('lists with the defaults and no filter the caller did not send', async () => {
    const { controller: c, calls } = controller();
    const page = await c.list({ businessId: BUSINESS }, {});
    expect(page.total).toBe(1);
    expect(page.items[0]?.id).toBe(PRODUCT);
    expect(calls[0]?.args[0]).toEqual({ businessId: BUSINESS, limit: 20, offset: 0 });
  });

  it('spreads every filter the caller sent', async () => {
    const { controller: c, calls } = controller();
    await c.list(
      { businessId: BUSINESS },
      { status: 'active', featured: false, categoryId: 'c', q: 'blend', limit: 5, offset: 10 },
    );
    expect(calls[0]?.args[0]).toEqual({
      businessId: BUSINESS,
      status: 'active',
      featured: false,
      categoryId: 'c',
      query: 'blend',
      limit: 5,
      offset: 10,
    });
  });

  it('creates, reads, edits and publishes through the service with the actor', async () => {
    const { controller: c, calls } = controller();
    expect(
      (await c.create(principal, { businessId: BUSINESS }, { name: 'Blend' } as never)).id,
    ).toBe(PRODUCT);
    expect((await c.get(params)).id).toBe(PRODUCT);
    expect((await c.update(principal, params, { name: 'Renamed' } as never)).name).toBe('Renamed');
    await c.setStatus(principal, params, { status: 'draft' } as never);
    await c.archive(principal, params);
    expect(calls.map((call) => call.method)).toEqual([
      'create',
      'get',
      'update',
      'setStatus',
      'setStatus',
    ]);
    expect(calls.at(-1)?.args).toEqual([PRODUCT, 'archived', OWNER]);
  });

  it('reads stats only for a product that exists', async () => {
    const { controller: c, calls } = controller();
    expect(await c.stats(params)).toEqual({ productId: PRODUCT, likes: 1 });
    expect(calls.map((call) => call.method)).toEqual(['get', 'statsFor']);

    const missing = controller({
      get: async () => {
        throw new ProductRejectedError('not_found', 'No such product.');
      },
    });
    await expect(missing.controller.stats(params)).rejects.toBeInstanceOf(NotFoundException);
    expect(missing.calls.map((call) => call.method)).toEqual([]);
  });
});
