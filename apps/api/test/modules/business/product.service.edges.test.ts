/**
 * `ProductService` — the branches `products.service.test.ts` leaves: the
 * public read's two refusals, zeroed stats before the first roll-up, images
 * attached at create, every field an edit can carry, the config limits, a
 * moderator's note and transaction, and the slug numbering running out.
 */

import { describe, expect, it } from 'vitest';

import { ProductEvents } from '../../../src/modules/business/products/product.events.js';
import {
  ProductRejectedError,
  ProductService,
} from '../../../src/modules/business/products/product.service.js';
import { PRODUCT_OWNER_TYPE } from '../../../src/modules/business/products/product-media-owner.contributor.js';
import { BUSINESS, FakeAudit, businessRow, fakeConfig, fakeDataSource } from './support/fakes.js';
import {
  ACTOR,
  FakeCategories,
  FakeMediaLookup,
  FakeProductStore,
  MEDIA,
  OTHER_MEDIA,
  productRow,
} from './support/product-fakes.js';

/** Keeps the whole envelope, so the actor the events class chose is assertable. */
class RecordingBus {
  readonly published: { name: string; payload: unknown; actor: unknown }[] = [];
  fail = false;

  async publish(event: { name: string; payload: unknown; actor: unknown }): Promise<void> {
    if (this.fail) throw new Error('bus down');
    this.published.push(event);
  }
}

function build(config: Record<string, unknown> = {}, listingStatus = 'published') {
  const store = new FakeProductStore();
  const media = new FakeMediaLookup();
  const bus = new RecordingBus();
  const audit = new FakeAudit();
  const businesses = {
    get: async (id: string) => {
      if (id !== BUSINESS) throw new Error('No such business.');
      return businessRow({ status: listingStatus as never, locationId: null });
    },
    configContext: async () => ({}),
  };
  const products = new ProductService(
    fakeDataSource(),
    store as never,
    fakeConfig({ 'product.review_required': false, ...config }),
    businesses as never,
    media as never,
    new ProductEvents(bus as never),
    audit as never,
    new FakeCategories() as never,
  );
  return { store, media, bus, audit, products };
}

async function reason(promise: Promise<unknown>): Promise<string> {
  const error = await promise.then(
    () => undefined,
    (caught: unknown) => caught,
  );
  expect(error).toBeInstanceOf(ProductRejectedError);
  return (error as ProductRejectedError).reason;
}

describe('reads', () => {
  it('serves a live product of a published listing, and 404s everything else', async () => {
    const h = build();
    h.store.put(productRow());
    expect((await h.products.getPublic(productRow().id)).id).toBe(productRow().id);

    h.store.put(productRow({ id: 'draft', status: 'draft' }));
    expect(await reason(h.products.getPublic('draft'))).toBe('not_found');

    h.store.put(productRow({ id: 'orphan', businessId: 'gone' }));
    expect(await reason(h.products.getPublic('orphan'))).toBe('not_found');

    const unpublished = build({}, 'draft');
    unpublished.store.put(productRow());
    expect(await reason(unpublished.products.getPublic(productRow().id))).toBe('not_found');
  });

  it('lists through the store and zeroes stats before the first roll-up', async () => {
    const h = build();
    h.store.put(productRow());
    expect((await h.products.list({ limit: 5, offset: 0 })).total).toBe(1);
    expect(await h.products.statsFor('never')).toEqual({
      productId: 'never',
      likes: 0,
      wishlists: 0,
      rates: 0,
      gifts: 0,
      createEvents: 0,
      shares: 0,
      visits: 0,
      lastAggregatedAt: null,
    });
    h.store.totals.set('rolled', { likes: 4 });
    expect(await h.products.statsFor('rolled')).toMatchObject({ likes: 4 });
  });
});

describe('create', () => {
  it('takes the given currency, tags, category and stock, and attaches owned images', async () => {
    const h = build();
    h.media.give(PRODUCT_OWNER_TYPE, 'product-0001', [MEDIA]);
    const created = await h.products.create(
      BUSINESS,
      {
        name: 'Mug',
        description: 'A mug',
        currency: 'EUR',
        categoryId: 'cat',
        tags: ['ceramic'],
        stockStatus: 'out_of_stock',
        images: [MEDIA],
      },
      ACTOR,
    );
    expect(created).toMatchObject({
      currency: 'EUR',
      categoryId: 'cat',
      tags: ['ceramic'],
      stockStatus: 'out_of_stock',
      images: [MEDIA],
    });
  });

  it('refuses images the product does not own, or one listed twice', async () => {
    const h = build();
    expect(await reason(h.products.create(BUSINESS, { name: 'Mug', images: [MEDIA] }, ACTOR))).toBe(
      'unknown_image',
    );

    const twice = build();
    twice.media.give(PRODUCT_OWNER_TYPE, 'product-0001', [MEDIA]);
    expect(
      await reason(twice.products.create(BUSINESS, { name: 'Mug', images: [MEDIA, MEDIA] }, ACTOR)),
    ).toBe('unknown_image');
  });

  it('refuses past the catalogue ceiling', async () => {
    const h = build({ 'product.max_per_business': 1 });
    await h.products.create(BUSINESS, { name: 'One' }, ACTOR);
    expect(await reason(h.products.create(BUSINESS, { name: 'Two' }, ACTOR))).toBe('too_many');
  });

  it('refuses each config limit', async () => {
    const h = build({
      'product.name_max_length': 3,
      'product.description_max_length': 3,
      'product.max_tags': 1,
      'media.max_images_per_entity': 1,
    });
    expect(await reason(h.products.create(BUSINESS, { name: 'Long name' }, ACTOR))).toBe(
      'too_long',
    );
    expect(
      await reason(h.products.create(BUSINESS, { name: 'Mug', description: 'Too long' }, ACTOR)),
    ).toBe('too_long');
    expect(
      await reason(h.products.create(BUSINESS, { name: 'Mug', tags: ['a', 'b'] }, ACTOR)),
    ).toBe('too_many');
    expect(
      await reason(
        h.products.create(BUSINESS, { name: 'Mug', images: [MEDIA, OTHER_MEDIA] }, ACTOR),
      ),
    ).toBe('too_many');
  });

  it('gives up on a slug after the numbered candidates run out', async () => {
    const h = build();
    h.store.slugTaken = async () => true;
    expect(await reason(h.products.create(BUSINESS, { name: 'Mug' }, ACTOR))).toBe('slug_taken');
  });
});

describe('category (TASK-257)', () => {
  it('refuses a business, unknown or disabled category on create', async () => {
    const h = build();
    for (const categoryId of ['business-cat', 'no-such-cat', 'disabled-cat']) {
      // oxlint-disable-next-line no-await-in-loop
      expect(await reason(h.products.create(BUSINESS, { name: 'Mug', categoryId }, ACTOR))).toBe(
        'unknown_category',
      );
    }
    expect(h.store.products.size).toBe(0);
  });

  it('refuses a move to a business category, and keeps the old one', async () => {
    const h = build();
    const row = h.store.put(productRow({ categoryId: 'cat' }));
    expect(await reason(h.products.update(row.id, { categoryId: 'business-cat' }, ACTOR))).toBe(
      'unknown_category',
    );
    expect(h.store.products.get(row.id)?.categoryId).toBe('cat');
  });

  it('still saves a product whose existing category was since disabled', async () => {
    const h = build();
    const row = h.store.put(productRow({ categoryId: 'disabled-cat' }));
    const updated = await h.products.update(
      row.id,
      { categoryId: 'disabled-cat', description: 'Still sold' },
      ACTOR,
    );
    expect(updated).toMatchObject({ categoryId: 'disabled-cat', description: 'Still sold' });
  });

  it('refuses a root that has kinds, naming one, and takes the kind (TASK-257b)', async () => {
    const h = build();
    const refused = await h.products
      .create(BUSINESS, { name: 'Horchata', categoryId: 'root-cat' }, ACTOR)
      .then(
        () => undefined,
        (caught: unknown) => caught,
      );
    expect(refused).toBeInstanceOf(ProductRejectedError);
    expect((refused as ProductRejectedError).reason).toBe('unknown_category');
    expect((refused as ProductRejectedError).message).toContain('Drinks');

    const filed = await h.products.create(
      BUSINESS,
      { name: 'Horchata', categoryId: 'kind-cat' },
      ACTOR,
    );
    expect(filed.categoryId).toBe('kind-cat');
  });

  it('still saves a product already filed on a root that has kinds', async () => {
    const h = build();
    const row = h.store.put(productRow({ categoryId: 'root-cat' }));
    const updated = await h.products.update(
      row.id,
      { categoryId: 'root-cat', description: 'Rice drink' },
      ACTOR,
    );
    expect(updated.categoryId).toBe('root-cat');
  });

  it('moves a product off a business category onto a product one', async () => {
    const h = build();
    const row = h.store.put(productRow({ categoryId: 'business-cat' }));
    const updated = await h.products.update(row.id, { categoryId: 'cat' }, ACTOR);
    expect(updated.categoryId).toBe('cat');
  });
});

describe('update', () => {
  it('writes every field an edit carries and announces an image change', async () => {
    const h = build();
    const row = h.store.put(productRow());
    h.media.give(PRODUCT_OWNER_TYPE, row.id, [MEDIA]);
    const updated = await h.products.update(
      row.id,
      {
        name: 'Renamed Blend',
        description: null,
        priceMinor: null,
        currency: 'USD',
        categoryId: null,
        tags: ['t'],
        images: [MEDIA],
        stockStatus: 'preorder',
        url: null,
      },
      ACTOR,
    );
    expect(updated).toMatchObject({
      name: 'Renamed Blend',
      slug: 'renamed-blend',
      description: null,
      priceMinor: null,
      currency: 'USD',
      categoryId: null,
      tags: ['t'],
      images: [MEDIA],
      stockStatus: 'preorder',
      url: null,
    });
    expect(h.bus.published.at(-1)?.payload).toMatchObject({ change: 'images' });

    const priced = await h.products.update(
      row.id,
      { priceMinor: 500, name: 'Renamed Blend' },
      ACTOR,
    );
    expect(priced.priceMinor).toBe('500');
  });

  it('sends an edit back to review and out of the featured pool', async () => {
    const h = build({ 'product.review_required': true });
    const row = h.store.put(productRow({ featured: true }));
    const updated = await h.products.update(row.id, { description: 'New' }, ACTOR);
    expect(updated).toMatchObject({ status: 'pending', featured: false });
  });

  it('refuses when the row vanished inside the transaction', async () => {
    const h = build();
    const row = h.store.put(productRow());
    h.store.update = async () => undefined;
    expect(await reason(h.products.update(row.id, { description: 'x' }, ACTOR))).toBe('not_found');
  });
});

describe('featured and status', () => {
  it('words a ceiling of one in the singular', async () => {
    const h = build();
    h.store.put(productRow({ id: 'other', featured: true }));
    const row = h.store.put(productRow());
    const error = await h.products
      .setFeatured(row.id, true, 1, ACTOR)
      .catch((caught: unknown) => caught);
    expect((error as Error).message).toBe('This plan features at most 1 product at a time.');
  });

  it('refuses to feature a product that is not live, and 404s one that vanished', async () => {
    const h = build();
    const draft = h.store.put(productRow({ id: 'draft', status: 'draft' }));
    expect(await reason(h.products.setFeatured(draft.id, true, null, ACTOR))).toBe('not_active');

    const row = h.store.put(productRow());
    h.store.update = async () => undefined;
    expect(await reason(h.products.setFeatured(row.id, false, null, ACTOR))).toBe('not_found');
    expect(await reason(h.products.setStatus(row.id, 'draft', ACTOR))).toBe('not_found');
  });

  it('writes a moderator’s note inside their transaction and audits nothing itself', async () => {
    const h = build();
    const row = h.store.put(productRow({ featured: true }));
    const updated = await h.products.setStatus(row.id, 'rejected', ACTOR, {
      byAdmin: true,
      note: 'Blurry',
      manager: {} as never,
    });
    expect(updated).toMatchObject({
      status: 'rejected',
      featured: false,
      moderationNote: 'Blurry',
    });
    expect(h.audit.records).toEqual([]);
    expect(h.bus.published.at(-1)).toMatchObject({
      payload: { change: 'status' },
      actor: { type: 'admin', id: ACTOR },
    });
  });

  it('announces a system change without an actor, and survives the bus failing', async () => {
    const h = build();
    const row = h.store.put(productRow());
    await h.products.setStatus(row.id, 'archived', null);
    expect(h.bus.published.at(-1)?.actor).toEqual({ type: 'system' });

    h.bus.fail = true;
    expect((await h.products.setStatus(row.id, 'draft', ACTOR)).status).toBe('draft');
  });
});
