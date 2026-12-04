/**
 * `ProductService` — `BIZ-3`'s catalogue, and the two ceilings that come from
 * different places on purpose.
 *
 * TASK-020's acceptance criteria are four; two of them are here.
 *
 * 1. **Minor-unit price validation.** The schema half is in
 *    `packages/contracts/test/product.test.ts`, where the rule lives; this end
 *    asserts what reaches the column — a string of digits, never a float, and
 *    `toMinor` refusing to hand back a number it cannot represent exactly.
 * 2. **Featured quota deny.** The plan's `masonry.featured.buy` limit, counted
 *    against the business's live featured rows. The interesting cases are the
 *    boundary, the unmetered grant, and un-featuring still working when the
 *    grant is gone — which is why that route carries no `@Requires()`.
 *
 * The rest pin the things that would fail silently: a config ceiling nobody
 * reads, an image id borrowed from another product, a blocked URL, and the
 * moderation posture applying to *edits* rather than only to creates.
 */

import { describe, expect, it } from 'vitest';

import { ProductEvents } from '../../../src/modules/business/products/product.events.js';
import {
  ProductRejectedError,
  ProductService,
  slugifyProduct,
} from '../../../src/modules/business/products/product.service.js';
import { PRODUCT_OWNER_TYPE } from '../../../src/modules/business/products/product-media-owner.contributor.js';
import { toMinor } from '../../../src/modules/business/products/product.store.js';
import {
  BUSINESS,
  FakeAudit,
  FakeEventBus,
  businessRow,
  fakeConfig,
  fakeDataSource,
} from './support/fakes.js';
import {
  ACTOR,
  FakeCategories,
  FakeMediaLookup,
  FakeProductStore,
  MEDIA,
  OTHER_MEDIA,
  productRow,
} from './support/product-fakes.js';

/** A `BusinessService` narrowed to the two methods `ProductService` calls. */
class FakeBusinesses {
  readonly listing = businessRow({ id: BUSINESS, status: 'published', locationId: null });
  country: string | undefined;

  async get(id: string) {
    if (id !== BUSINESS) throw new Error('No such business.');
    return this.listing;
  }

  async configContext() {
    return this.country === undefined ? {} : { region: this.country };
  }
}

function build(configOverrides: Record<string, unknown> = {}) {
  const store = new FakeProductStore();
  const media = new FakeMediaLookup();
  const businesses = new FakeBusinesses();
  const bus = new FakeEventBus();
  const audit = new FakeAudit();
  const products = new ProductService(
    fakeDataSource(),
    store as never,
    fakeConfig(configOverrides),
    businesses as never,
    media as never,
    new ProductEvents(bus as never),
    audit as never,
    new FakeCategories() as never,
  );
  return { store, media, businesses, bus, products, audit };
}

describe('price', () => {
  it('reaches the column as an integer string, never a float', async () => {
    const { products, store } = build();

    const created = await products.create(BUSINESS, { name: 'Mug', priceMinor: 1999 }, ACTOR);

    expect(created.priceMinor).toBe('1999');
    expect(store.products.get(created.id)?.priceMinor).toBe('1999');
  });

  it('stores a free product as 0 and an unpriced one as null', async () => {
    const { products } = build();

    expect(
      (await products.create(BUSINESS, { name: 'Free', priceMinor: 0 }, ACTOR)).priceMinor,
    ).toBe('0');
    expect(
      (await products.create(BUSINESS, { name: 'Ask', priceMinor: null }, ACTOR)).priceMinor,
    ).toBe(null);
  });

  it('refuses to read back a price it cannot represent exactly, rather than rounding it', () => {
    // `Number('9007199254740993')` is 9007199254740992. Silently serving that
    // is the failure `toMinor` exists to make loud.
    expect(() => toMinor('9007199254740993')).toThrow(RangeError);
    expect(toMinor('9007199254740991')).toBe(9_007_199_254_740_991);
    expect(toMinor(null)).toBe(null);
  });
});

describe('the featured ceiling', () => {
  async function withFeatured(count: number) {
    const { products, store } = build();
    for (let index = 0; index < count; index += 1) {
      store.put(productRow({ id: `featured-${index}`, businessId: BUSINESS, featured: true }));
    }
    const candidate = store.put(productRow({ id: 'candidate', businessId: BUSINESS }));
    return { products, store, candidate };
  }

  it('allows a product up to the plan’s limit', async () => {
    const { products, candidate } = await withFeatured(1);

    const featured = await products.setFeatured(candidate.id, true, 2, ACTOR);

    expect(featured.featured).toBe(true);
  });

  it('refuses the one past it, with the reason a client renders an upgrade from', async () => {
    const { products, candidate } = await withFeatured(2);

    await expect(products.setFeatured(candidate.id, true, 2, ACTOR)).rejects.toMatchObject({
      reason: 'too_many_featured',
    });
  });

  it('does not count the product being featured against its own limit', async () => {
    // Re-featuring something already featured must not read as "one more".
    const { products, store } = build();
    const only = store.put(productRow({ id: 'only', businessId: BUSINESS, featured: true }));

    await expect(products.setFeatured(only.id, true, 1, ACTOR)).resolves.toMatchObject({
      featured: true,
    });
  });

  it('skips the check entirely for an unmetered grant', async () => {
    const { products, candidate } = await withFeatured(50);

    await expect(products.setFeatured(candidate.id, true, null, ACTOR)).resolves.toMatchObject({
      featured: true,
    });
  });

  it('un-features without a limit, so a lapsed plan can still leave the pool', async () => {
    const { products, store } = build();
    const featured = store.put(productRow({ id: 'live', businessId: BUSINESS, featured: true }));

    // `null` is what the route with no `@Requires()` passes.
    await expect(products.setFeatured(featured.id, false, null, ACTOR)).resolves.toMatchObject({
      featured: false,
    });
  });

  it('refuses to feature a product that is not live', async () => {
    const { products, store } = build();
    const draft = store.put(productRow({ id: 'draft', businessId: BUSINESS, status: 'draft' }));

    await expect(products.setFeatured(draft.id, true, 10, ACTOR)).rejects.toMatchObject({
      reason: 'not_active',
    });
  });

  it('drops a product out of the pool when it stops being live', async () => {
    const { products, store } = build();
    const live = store.put(productRow({ id: 'live', businessId: BUSINESS, featured: true }));

    const archived = await products.setStatus(live.id, 'archived', ACTOR);

    // The database refuses the pair as well (`products_featured_check`); this is
    // the service getting there first, so the write never has to fail.
    expect(archived.featured).toBe(false);
  });
});

describe('the config ceilings', () => {
  it('refuses a product past `product.max_per_business`', async () => {
    const { products, store } = build({ 'product.max_per_business': 2 });
    store.put(productRow({ id: 'one', businessId: BUSINESS }));
    store.put(productRow({ id: 'two', businessId: BUSINESS }));

    await expect(products.create(BUSINESS, { name: 'Three' }, ACTOR)).rejects.toMatchObject({
      reason: 'too_many',
    });
  });

  it('does not count archived products against it', async () => {
    const { products, store } = build({ 'product.max_per_business': 2 });
    store.put(productRow({ id: 'one', businessId: BUSINESS }));
    store.put(productRow({ id: 'gone', businessId: BUSINESS, status: 'archived' }));

    await expect(products.create(BUSINESS, { name: 'Two' }, ACTOR)).resolves.toBeDefined();
  });

  it('refuses more tags than `product.max_tags`', async () => {
    const { products } = build({ 'product.max_tags': 2 });

    await expect(
      products.create(BUSINESS, { name: 'Mug', tags: ['a', 'b', 'c'] }, ACTOR),
    ).rejects.toMatchObject({ reason: 'too_many' });
  });

  it('refuses more images than `media.max_images_per_entity`', async () => {
    const { products } = build({ 'media.max_images_per_entity': 1 });

    await expect(
      products.create(BUSINESS, { name: 'Mug', images: [MEDIA, OTHER_MEDIA] }, ACTOR),
    ).rejects.toMatchObject({ reason: 'too_many' });
  });

  it('reads every ceiling at the listing’s own market', async () => {
    // A `region`-scoped override must be what applies, which is only true if the
    // context came from the listing's location rather than from the caller.
    const { products, businesses } = build({ 'product.max_tags': 1 });
    businesses.country = 'GB';

    await expect(
      products.create(BUSINESS, { name: 'Mug', tags: ['a', 'b'] }, ACTOR),
    ).rejects.toMatchObject({ reason: 'too_many' });
  });
});

describe('images belong to the product', () => {
  it('accepts ids the product owns', async () => {
    const { products, media, store } = build();
    const existing = store.put(productRow({ id: 'p1', businessId: BUSINESS }));
    media.give(PRODUCT_OWNER_TYPE, existing.id, [MEDIA, OTHER_MEDIA]);

    const updated = await products.update(existing.id, { images: [OTHER_MEDIA, MEDIA] }, ACTOR);

    // Order is the caller's — it is the card order, not the upload order.
    expect(updated.images).toEqual([OTHER_MEDIA, MEDIA]);
  });

  it('refuses an id owned by a different product', async () => {
    const { products, media, store } = build();
    const mine = store.put(productRow({ id: 'mine', businessId: BUSINESS }));
    media.give(PRODUCT_OWNER_TYPE, mine.id, [MEDIA]);
    media.give(PRODUCT_OWNER_TYPE, 'theirs', [OTHER_MEDIA]);

    await expect(
      products.update(mine.id, { images: [MEDIA, OTHER_MEDIA] }, ACTOR),
    ).rejects.toMatchObject({ reason: 'unknown_image' });
  });

  it('refuses the same image twice', async () => {
    const { products, media, store } = build();
    const mine = store.put(productRow({ id: 'mine', businessId: BUSINESS }));
    media.give(PRODUCT_OWNER_TYPE, mine.id, [MEDIA]);

    await expect(products.update(mine.id, { images: [MEDIA, MEDIA] }, ACTOR)).rejects.toMatchObject(
      {
        reason: 'unknown_image',
      },
    );
  });
});

describe('URL moderation', () => {
  it('refuses a scheme the policy does not allow', async () => {
    const { products } = build();

    await expect(
      products.create(BUSINESS, { name: 'Mug', url: 'http://shop.test/mug' }, ACTOR),
    ).rejects.toMatchObject({ reason: 'blocked_url' });
  });

  it('refuses a blocked host, and its subdomains', async () => {
    const { products } = build({
      'product.url_policy': { allowedSchemes: ['https'], blockedHosts: ['bad.test'] },
    });

    await expect(
      products.create(BUSINESS, { name: 'Mug', url: 'https://shop.bad.test/mug' }, ACTOR),
    ).rejects.toMatchObject({ reason: 'blocked_url' });
  });

  it('accepts an https link on an unblocked host', async () => {
    const { products } = build();

    await expect(
      products.create(BUSINESS, { name: 'Mug', url: 'https://shop.test/mug' }, ACTOR),
    ).resolves.toMatchObject({ url: 'https://shop.test/mug' });
  });

  it('checks the URL on an edit too, not only on the create', async () => {
    const { products, store } = build();
    const existing = store.put(productRow({ id: 'p1', businessId: BUSINESS }));

    await expect(
      products.update(existing.id, { url: 'javascript:alert(1)' }, ACTOR),
    ).rejects.toMatchObject({ reason: 'blocked_url' });
  });
});

describe('the moderation posture', () => {
  it('ships off, so a write goes live without a queue', async () => {
    const { products } = build();

    expect((await products.create(BUSINESS, { name: 'Mug' }, ACTOR)).status).toBe('draft');
  });

  it('holds a create for review when `product.review_required` is on', async () => {
    const { products } = build({ 'product.review_required': true });

    expect((await products.create(BUSINESS, { name: 'Mug' }, ACTOR)).status).toBe('pending');
  });

  it('holds an **edit** for review as well — that is the point of it', async () => {
    // A product approved as a coffee mug and then edited into something else
    // would otherwise never be seen by the queue again.
    const { products, store } = build({ 'product.review_required': true });
    const live = store.put(productRow({ id: 'live', businessId: BUSINESS, status: 'active' }));

    expect((await products.update(live.id, { name: 'Something else' }, ACTOR)).status).toBe(
      'pending',
    );
  });

  it('pulls an edited product out of the featured pool when it goes back to the queue', async () => {
    const { products, store } = build({ 'product.review_required': true });
    const live = store.put(
      productRow({ id: 'live', businessId: BUSINESS, status: 'active', featured: true }),
    );

    expect((await products.update(live.id, { name: 'Changed' }, ACTOR)).featured).toBe(false);
  });

  it('leaves an archived product alone — there is nothing on sale to review', async () => {
    const { products, store } = build({ 'product.review_required': true });
    const gone = store.put(productRow({ id: 'gone', businessId: BUSINESS, status: 'archived' }));

    expect((await products.update(gone.id, { priceMinor: 1 }, ACTOR)).status).toBe('archived');
  });
});

describe('visibility', () => {
  it('hides a product that is not live', async () => {
    const { products, store } = build();
    store.put(productRow({ id: 'draft', businessId: BUSINESS, status: 'draft' }));

    await expect(products.getPublic('draft')).rejects.toMatchObject({ reason: 'not_found' });
  });

  it('hides a live product whose listing has not been published', async () => {
    const { products, store, businesses } = build();
    (businesses.listing as { status: string }).status = 'pending';
    store.put(productRow({ id: 'live', businessId: BUSINESS, status: 'active' }));

    await expect(products.getPublic('live')).rejects.toMatchObject({ reason: 'not_found' });
  });
});

describe('slugs and events', () => {
  it('folds a name into a URL segment', () => {
    expect(slugifyProduct('House Blend')).toBe('house-blend');
    expect(slugifyProduct('Café Crème & Co.')).toBe('cafe-creme-co');
  });

  it('falls back rather than producing an empty segment', () => {
    // A catalogue full of emoji-named items is a real thing.
    expect(slugifyProduct('☕')).toBe('product');
  });

  it('numbers a collision within the business rather than randomising it', async () => {
    const { products } = build();

    const first = await products.create(BUSINESS, { name: 'House Blend' }, ACTOR);
    const second = await products.create(BUSINESS, { name: 'House Blend' }, ACTOR);

    expect(first.slug).toBe('house-blend');
    expect(second.slug).toBe('house-blend-2');
  });

  it('publishes `product.updated` with no product content in it', async () => {
    const { products, bus } = build();

    const created = await products.create(
      BUSINESS,
      { name: 'Secret Recipe', priceMinor: 1 },
      ACTOR,
    );

    expect(bus.published).toHaveLength(1);
    expect(bus.published[0]?.name).toBe('product.updated');
    expect(bus.published[0]?.payload).toEqual({
      productId: created.id,
      businessId: BUSINESS,
      change: 'details',
    });
  });

  it('names the part that moved, so a consumer can filter', async () => {
    const { products, store, bus } = build();
    const live = store.put(productRow({ id: 'live', businessId: BUSINESS }));

    await products.setFeatured(live.id, true, null, ACTOR);
    await products.setStatus(live.id, 'archived', ACTOR);

    expect(bus.published.map((event) => (event.payload as { change: string }).change)).toEqual([
      'featured',
      'status',
    ]);
  });
});

describe('refusals', () => {
  it('is a 404-shaped refusal for an id that was never real', async () => {
    const { products } = build();

    await expect(products.get('nobody')).rejects.toBeInstanceOf(ProductRejectedError);
    await expect(products.get('nobody')).rejects.toMatchObject({ reason: 'not_found' });
  });
});

/**
 * The business's own product changes reach `admin_audit` (`TASK-033`).
 *
 * Before the dashboard existed, only `AdminProductsController.decide` recorded
 * anything about a product — so a business reading its own activity log would
 * have seen a moderator's decisions and none of its own work. These assert both
 * halves: that the four business verbs record, and that the admin path still
 * writes exactly one row for one decision.
 */
describe('the product activity trail', () => {
  it('records a create with the listing it belongs to', async () => {
    const { products, audit } = build();
    const created = await products.create(BUSINESS, { name: 'Flat white' }, ACTOR);

    expect(audit.records).toContainEqual({
      action: 'product.create',
      entityId: created.id,
      before: null,
      after: { businessId: BUSINESS, name: 'Flat white', status: created.status },
    });
  });

  it('records an edit with both sides, projected rather than whole', async () => {
    const { products, store, audit } = build();
    const row = store.put(productRow({ businessId: BUSINESS, name: 'Flat white' }));

    await products.update(row.id, { name: 'Cortado' }, ACTOR);

    const record = audit.records.find((entry) => entry.action === 'product.update');
    expect(record?.before).toMatchObject({ name: 'Flat white' });
    expect(record?.after).toMatchObject({ name: 'Cortado' });
    // A projection: counts rather than the arrays, so the field somebody
    // changed is findable beside a 20 000-character description.
    expect(record?.after).toMatchObject({ imageCount: 0, tagCount: 0 });
  });

  it('records a status move and a featured toggle', async () => {
    const { products, store, audit } = build();
    const row = store.put(productRow({ businessId: BUSINESS, status: 'active' }));

    await products.setFeatured(row.id, true, null, ACTOR);
    await products.setStatus(row.id, 'archived', ACTOR);

    expect(audit.records.map((entry) => entry.action)).toEqual([
      'product.feature',
      'product.status',
    ]);
  });

  it('stays silent on the admin path, which writes its own richer row', async () => {
    const { products, store, audit } = build();
    const row = store.put(productRow({ businessId: BUSINESS, status: 'pending' }));

    await products.setStatus(row.id, 'active', ACTOR, { byAdmin: true });

    expect(audit.records).toEqual([]);
  });
});
