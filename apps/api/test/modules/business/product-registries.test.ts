/**
 * The two cross-module seams `products/` opens (`MED-1`, `AUTH-6`).
 *
 * Beside `registries.test.ts`, which covers the listing's three, and each has a
 * failure mode that is silent without a test:
 *
 * 1. **The `product` media owner type.** `MEDIA_OWNER_TYPES` has carried an
 *    unclaimed `product` entry since P17, which the registry answers as a 403
 *    on every upload. Claiming it makes a product gallery work; getting
 *    `isVisible` wrong makes an unpublished product's photos readable by
 *    anybody. The permission is `permission.product.manage` at the **business's**
 *    scope — feature map §38's ladder gives Marketing the catalogue without
 *    giving it the listing, and asking for `permission.business.edit` here would
 *    quietly hand every photo uploader the opening hours.
 *
 * 2. **Erasure of the card-action log.** This is the seam that would fail most
 *    quietly of all. Cassandra deletes only by primary key, and
 *    `product_action_log`'s key is the *product* — so without
 *    `product_actions_by_user` there is no way to find a person's rows and
 *    erasure leaves every one of them, with nothing at runtime saying so. The
 *    order matters too: the log rows go first and the index partition last, so a
 *    failure halfway leaves entries that still point at what they have not
 *    reached.
 */

import { describe, expect, it } from 'vitest';

import { ProductDataRightsContributor } from '../../../src/modules/business/products/product-data-rights.contributor.js';
import { ProductMediaOwnerContributor } from '../../../src/modules/business/products/product-media-owner.contributor.js';
import { BUSINESS, FakeBusinessStore, OWNER, businessRow } from './support/fakes.js';
import {
  ACTOR,
  FakeCassandra,
  FakeLikeStore,
  FakeProductStore,
  PRODUCT,
  productRow,
} from './support/product-fakes.js';

const PRINCIPAL = { id: OWNER } as never;

/** One `product_actions_by_user` row, as the driver hands it back. */
const entry = (overrides: Record<string, unknown> = {}) => ({
  ts: new Date('2026-06-01T10:00:00Z'),
  action_id: 'action-1',
  day: '2026-06-01',
  product_id: PRODUCT,
  business_id: BUSINESS,
  type: 'like',
  rating: null,
  ...overrides,
});

class FakeMediaRegistry {
  readonly registered: string[] = [];
  register(contributor: { ownerType: string }): void {
    this.registered.push(contributor.ownerType);
  }
}

class FakeScopedRbac {
  readonly asked: { userId: string; permission: string; scopeId?: string }[] = [];
  constructor(private readonly allow: boolean) {}
  async can(userId: string, permission: string, scopeId?: string): Promise<boolean> {
    this.asked.push({ userId, permission, scopeId });
    return this.allow;
  }
}

function mediaContributor(allow: boolean, productStatus = 'active', listingStatus = 'published') {
  const products = new FakeProductStore();
  const businesses = new FakeBusinessStore();
  products.put(productRow({ id: PRODUCT, businessId: BUSINESS, status: productStatus as never }));
  businesses.put(businessRow({ id: BUSINESS, status: listingStatus as never }));

  const rbac = new FakeScopedRbac(allow);
  const registry = new FakeMediaRegistry();
  const contributor = new ProductMediaOwnerContributor(
    registry as never,
    rbac as never,
    products as never,
    businesses as never,
  );
  return { contributor, registry, rbac, products, businesses };
}

describe('the product media owner type', () => {
  it('claims `product`, which was a 403 on every upload until now', () => {
    const { contributor, registry } = mediaContributor(true);

    contributor.onModuleInit();

    expect(registry.registered).toEqual(['product']);
  });

  it('asks permission.product.manage at the business’s scope, not the listing’s edit permission', async () => {
    const { contributor, rbac } = mediaContributor(true);

    expect(await contributor.canManage(PRINCIPAL, PRODUCT)).toBe(true);
    expect(rbac.asked).toEqual([
      { userId: OWNER, permission: 'permission.product.manage', scopeId: BUSINESS },
    ]);
  });

  it('refuses management of a product that does not exist, without asking RBAC', async () => {
    const { contributor, rbac } = mediaContributor(true);

    expect(await contributor.canManage(PRINCIPAL, 'nobody')).toBe(false);
    expect(rbac.asked).toHaveLength(0);
  });

  it('shows a live product’s gallery to anybody, signed in or not', async () => {
    const { contributor } = mediaContributor(false);

    expect(await contributor.isVisible(null, PRODUCT)).toBe(true);
  });

  it('hides a live product whose listing is not published', async () => {
    const { contributor } = mediaContributor(false, 'active', 'pending');

    expect(await contributor.isVisible(null, PRODUCT)).toBe(false);
  });

  it('hides a draft product from the public', async () => {
    const { contributor } = mediaContributor(false, 'draft');

    expect(await contributor.isVisible(null, PRODUCT)).toBe(false);
  });

  it('shows a draft to somebody who could manage it — they just uploaded the photo', async () => {
    const { contributor } = mediaContributor(true, 'draft');

    expect(await contributor.isVisible(PRINCIPAL, PRODUCT)).toBe(true);
  });

  it('is a 404 for an id that was never real', async () => {
    const { contributor } = mediaContributor(true);

    expect(await contributor.isVisible(PRINCIPAL, 'nobody')).toBe(false);
  });
});

describe('erasure of the card-action log (AUTH-6)', () => {
  class FakeRegistry {
    readonly names: string[] = [];
    register(contributor: { name: string }): void {
      this.names.push(contributor.name);
    }
  }

  /**
   * `erase` and `exportFor` are private — the registry is the only caller in
   * production. Reached through the same narrowing `registries.test.ts` uses,
   * so the seam is tested without widening the class's surface.
   */
  interface DataRights {
    erase(userId: string): Promise<{ removed: Record<string, number> }>;
    exportFor(userId: string): Promise<unknown>;
  }

  function build(entries: Record<string, unknown>[] = []) {
    const cassandra = new FakeCassandra();
    cassandra.rowsToReturn = entries;
    const registry = new FakeRegistry();
    const likes = new FakeLikeStore();
    const built = new ProductDataRightsContributor(
      cassandra as never,
      registry as never,
      likes as never,
    );
    return { cassandra, registry, likes, contributor: built, rights: built as never as DataRights };
  }

  it('registers under its own name, not folded into the listing’s', () => {
    const { contributor, registry } = build();

    contributor.onModuleInit();

    // Two contributors because they erase different things in different stores
    // for different reasons — a listing is unclaimed, a history is deleted.
    expect(registry.names).toEqual(['product']);
  });

  it('deletes the log rows it found, and then the index partition', async () => {
    const { rights, cassandra } = build([entry(), entry({ action_id: 'action-2' })]);

    const outcome = await rights.erase(ACTOR);

    expect(outcome.removed).toEqual({
      product_action_log: 2,
      product_actions_by_user: 2,
      product_likes: 0,
    });
    // The log rows go in a batch…
    expect(cassandra.batches).toHaveLength(1);
    expect(cassandra.batches[0]).toHaveLength(2);
    expect(cassandra.batches[0]?.[0]?.query).toContain('DELETE FROM product_action_log');
    // …and the partition delete is the last statement, not the first.
    const last = cassandra.executed.at(-1);
    expect(last?.query).toContain('DELETE FROM product_actions_by_user');
    expect(last?.params).toEqual([ACTOR]);
  });

  it('addresses each log row by its full primary key', async () => {
    // The only way Cassandra deletes one — and the reason the index exists.
    const { rights, cassandra } = build([entry()]);

    await rights.erase(ACTOR);

    expect(cassandra.batches[0]?.[0]?.params).toEqual([
      PRODUCT,
      '2026-06-01',
      new Date('2026-06-01T10:00:00Z'),
      'action-1',
    ]);
  });

  it('is idempotent: a second run finds nothing and still succeeds', async () => {
    const { rights, cassandra } = build([]);

    const outcome = await rights.erase(ACTOR);

    expect(outcome.removed).toEqual({
      product_action_log: 0,
      product_actions_by_user: 0,
      product_likes: 0,
    });
    expect(cassandra.batches).toHaveLength(0);
  });

  it('erases the person’s likes and only theirs (TASK-181)', async () => {
    const { rights, likes } = build([]);
    await likes.like(PRODUCT, ACTOR);
    await likes.like(PRODUCT, 'someone-else');

    const outcome = await rights.erase(ACTOR);

    expect(outcome.removed.product_likes).toBe(1);
    expect(await likes.likedAmong(ACTOR, [PRODUCT])).toEqual(new Set());
    expect(await likes.count(PRODUCT)).toBe(1);
  });

  it('exports the products the person likes now', async () => {
    const { rights, likes } = build([]);
    await likes.like(PRODUCT, ACTOR);

    const section = (await rights.exportFor(ACTOR)) as { likes: unknown[] };

    expect(section.likes).toEqual([{ productId: PRODUCT, likedAt: '2026-06-02T00:00:00.000Z' }]);
  });

  it('exports the history as the person’s own record', async () => {
    const { rights } = build([entry({ type: 'rate', rating: 4 })]);

    const section = (await rights.exportFor(ACTOR)) as { cardActions: unknown[] };

    expect(section.cardActions).toEqual([
      {
        at: '2026-06-01T10:00:00.000Z',
        productId: PRODUCT,
        businessId: BUSINESS,
        type: 'rate',
        rating: 4,
      },
    ]);
  });
});
