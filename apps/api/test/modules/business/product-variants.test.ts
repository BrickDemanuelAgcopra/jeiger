/**
 * `ProductVariantService` and its place in `ProductService` — TASK-294
 * (`BIZ-12` C, PDD §8.15 C).
 *
 * What a fake store can prove: a dress in 3 colours × 4 sizes is written as 12
 * combinations, each priced and stocked; a third axis is refused as
 * `too_many_variant_axes` and a combination that is not the axes' as
 * `variant_invalid`, before the transaction; an axis edit keeps the rows that
 * still exist (their ids), archives the rest and adds the new; the product's
 * own price becomes the lowest active priced combination's and its stock
 * follows theirs, written with the product; a photo must be the product's; and
 * a sale reads the combination's own price and refuses a sold-out or archived
 * one. The SQL is the integration suite's.
 */

import { describe, expect, it } from 'vitest';
import type { ProductVariantAxes } from '@jeiger/contracts';

import { ProductEvents } from '../../../src/modules/business/products/product.events.js';
import { ProductService } from '../../../src/modules/business/products/product.service.js';
import { PRODUCT_OWNER_TYPE } from '../../../src/modules/business/products/product-media-owner.contributor.js';
import {
  ProductVariantRejectedError,
  ProductVariantService,
} from '../../../src/modules/business/products/product-variant.service.js';
import type {
  StoredVariant,
  VariantValues,
} from '../../../src/modules/business/products/product-variant.store.js';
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
  productRow,
} from './support/product-fakes.js';

/** The store's methods over two maps, recording each write. */
class FakeVariantStore {
  readonly axes = new Map<string, ProductVariantAxes>();
  readonly rows: StoredVariant[] = [];
  readonly writes: string[] = [];
  private sequence = 0;

  async axesOf(productId: string) {
    return this.axes.get(productId) ?? [];
  }

  async setAxes(productId: string, axes: ProductVariantAxes) {
    this.writes.push('axes');
    this.axes.set(productId, axes);
  }

  async variantsOf(productId: string, options: { activeOnly?: boolean } = {}) {
    return this.rows
      .filter(
        (row) =>
          row.productId === productId && (options.activeOnly !== true || row.status === 'active'),
      )
      .toSorted((a, b) => a.position - b.position);
  }

  async withVariants(productIds: readonly string[]) {
    return new Set(
      this.rows
        .filter((row) => row.status === 'active' && productIds.includes(row.productId))
        .map((row) => row.productId),
    );
  }

  async insert(productId: string, values: VariantValues) {
    this.sequence += 1;
    this.writes.push(`insert:${values.options.join('/')}`);
    this.rows.push({
      id: `variant-${this.sequence}`,
      productId,
      options: [...values.options],
      sku: values.sku,
      priceMinor: values.priceMinor,
      stockStatus: values.stockStatus,
      imageId: values.imageId,
      position: values.position,
      status: 'active',
    });
  }

  async update(id: string, values: VariantValues) {
    this.writes.push(`update:${values.options.join('/')}`);
    const index = this.rows.findIndex((row) => row.id === id);
    const row = this.rows[index];
    if (row === undefined) throw new Error(`no variant ${id}`);
    this.rows[index] = { ...row, ...values, options: [...values.options], status: 'active' };
  }

  async archive(ids: readonly string[]) {
    for (const id of ids) {
      this.writes.push(`archive:${id}`);
      const index = this.rows.findIndex((row) => row.id === id);
      const row = this.rows[index];
      if (row !== undefined) this.rows[index] = { ...row, status: 'archived' };
    }
  }
}

const COLOURS = ['Navy', 'Red', 'Black'];
const SIZES = ['S', 'M', 'L', 'XL'];

const axis = (name: string, values: readonly string[]) => ({
  name,
  options: values.map((value) => ({ value, imageId: null })),
});

const DRESS_AXES = [axis('Color Family', COLOURS), axis('Size', SIZES)];

/** Every combination priced ₱1,000 + ₱50 a size step, XL sold out. */
const DRESS_PRICES = COLOURS.flatMap((colour) =>
  SIZES.map((size, step) => ({
    options: [colour, size],
    priceMinor: 100_000 + step * 5_000,
    stockStatus: size === 'XL' ? ('out_of_stock' as const) : ('in_stock' as const),
    sku: `DRESS-${colour}-${size}`.toUpperCase(),
  })),
);

function build() {
  const store = new FakeVariantStore();
  const variants = new ProductVariantService(store as never);
  return { store, variants };
}

async function refusal(work: () => Promise<unknown>): Promise<ProductVariantRejectedError> {
  try {
    await work();
  } catch (error) {
    if (error instanceof ProductVariantRejectedError) return error;
    throw error;
  }
  throw new Error('Expected a refusal.');
}

const fieldsOf = (error: ProductVariantRejectedError) =>
  (error.getResponse() as { fieldErrors: { field: string; code: string }[] }).fieldErrors.map(
    (entry) => `${entry.field}:${entry.code}`,
  );

describe('planning a variants write', () => {
  it('plans 12 combinations for 3 colours × 4 sizes, each priced and stocked', async () => {
    const { variants } = build();
    const plan = await variants.plan({
      productId: null,
      variantAxes: DRESS_AXES,
      variants: DRESS_PRICES,
      productStockStatus: 'in_stock',
    });
    expect(plan?.variants).toHaveLength(12);
    expect(plan?.variants[1]).toMatchObject({
      options: ['Navy', 'M'],
      priceMinor: 105_000,
      stockStatus: 'in_stock',
      sku: 'DRESS-NAVY-M',
      position: 1,
    });
    expect(plan?.variants[3]?.stockStatus).toBe('out_of_stock');
    // The product's own price and stock follow the combinations.
    expect(plan?.priceMinor).toBe(100_000);
    expect(plan?.stockStatus).toBe('in_stock');
  });

  it('refuses a third axis as too_many_variant_axes, a 422', async () => {
    const { variants } = build();
    const error = await refusal(() =>
      variants.plan({
        productId: null,
        variantAxes: [...DRESS_AXES, axis('Material', ['Cotton'])],
        variants: undefined,
        productStockStatus: 'in_stock',
      }),
    );
    expect(error.getStatus()).toBe(422);
    expect(error.reason).toBe('too_many_variant_axes');
    expect(fieldsOf(error)).toEqual(['variantAxes.2:too_many_variant_axes']);
  });

  it('refuses a combination that is not the axes’, an option listed twice, and the other stock vocabulary', async () => {
    const { variants } = build();
    const unknown = await refusal(() =>
      variants.plan({
        productId: null,
        variantAxes: DRESS_AXES,
        variants: [{ options: ['Green', 'M'], priceMinor: 1 }],
        productStockStatus: 'in_stock',
      }),
    );
    expect(unknown.reason).toBe('variant_invalid');
    expect(fieldsOf(unknown)).toEqual(['variants.0.options:variant_invalid']);

    const twice = await refusal(() =>
      variants.plan({
        productId: null,
        variantAxes: [axis('Size', ['M', 'm'])],
        variants: undefined,
        productStockStatus: 'in_stock',
      }),
    );
    expect(fieldsOf(twice)).toEqual(['variantAxes.0.options.1.value:variant_invalid']);

    const vocabulary = await refusal(() =>
      variants.plan({
        productId: null,
        variantAxes: DRESS_AXES,
        variants: [{ options: ['Navy', 'M'], stockStatus: 'fully_booked' }],
        productStockStatus: 'in_stock',
      }),
    );
    expect(fieldsOf(vocabulary)).toEqual(['variants.0.stockStatus:variant_invalid']);
  });

  it('keeps the rows an axis edit leaves, archives the rest and adds the new', async () => {
    const { store, variants } = build();
    const first = await variants.plan({
      productId: 'p1',
      variantAxes: DRESS_AXES,
      variants: DRESS_PRICES,
      productStockStatus: 'in_stock',
    });
    if (first === undefined) throw new Error('fixture');
    await variants.apply({} as never, 'p1', first);
    const navyM = store.rows.find((row) => row.options.join('/') === 'Navy/M');

    // Red is dropped, Green is added.
    const next = await variants.plan({
      productId: 'p1',
      variantAxes: [axis('Color Family', ['Navy', 'Black', 'Green']), axis('Size', SIZES)],
      variants: undefined,
      productStockStatus: 'in_stock',
    });
    expect(next?.archiveIds).toHaveLength(4);
    const kept = next?.variants.find((row) => row.options.join('/') === 'Navy/M');
    expect(kept).toMatchObject({ id: navyM?.id, priceMinor: 105_000 });
    const added = next?.variants.find((row) => row.options.join('/') === 'Green/M');
    expect(added?.id).toBeUndefined();
    expect(added?.priceMinor).toBeNull();
  });

  it('removes every combination with no axes and leaves the product’s price as it is', async () => {
    const { store, variants } = build();
    const first = await variants.plan({
      productId: 'p1',
      variantAxes: DRESS_AXES,
      variants: DRESS_PRICES,
      productStockStatus: 'in_stock',
    });
    if (first === undefined) throw new Error('fixture');
    await variants.apply({} as never, 'p1', first);

    const cleared = await variants.plan({
      productId: 'p1',
      variantAxes: null,
      variants: undefined,
      productStockStatus: 'in_stock',
    });
    expect(cleared?.variants).toEqual([]);
    expect(cleared?.archiveIds).toHaveLength(12);
    expect(cleared?.priceMinor).toBeUndefined();
    expect(
      await variants.plan({
        productId: 'p1',
        variantAxes: undefined,
        variants: undefined,
        productStockStatus: 'in_stock',
      }),
    ).toBeUndefined();
    expect(store.rows).toHaveLength(12);
  });
});

describe('what a sale reads', () => {
  async function dress() {
    const built = build();
    const plan = await built.variants.plan({
      productId: 'p1',
      variantAxes: DRESS_AXES,
      variants: DRESS_PRICES,
      productStockStatus: 'in_stock',
    });
    if (plan === undefined) throw new Error('fixture');
    await built.variants.apply({} as never, 'p1', plan);
    const idOf = (options: string) =>
      built.store.rows.find((row) => row.options.join('/') === options)?.id ?? '';
    return { ...built, idOf };
  }

  it('needs a variant, and reads its own price and label', async () => {
    const { variants, idOf } = await dress();
    expect(await variants.saleVariant('p1', undefined)).toEqual({ kind: 'required' });
    expect(await variants.saleVariant('p1', idOf('Red/L'))).toEqual({
      kind: 'variant',
      id: idOf('Red/L'),
      label: 'Red / L',
      priceMinor: 110_000,
      stockStatus: 'in_stock',
    });
  });

  it('refuses a sold-out, archived or foreign variant, and an id for a product without any', async () => {
    const { store, variants, idOf } = await dress();
    expect(await variants.saleVariant('p1', idOf('Navy/XL'))).toEqual({ kind: 'unavailable' });
    expect(await variants.saleVariant('p1', 'not-a-variant')).toEqual({ kind: 'unavailable' });
    await store.archive([idOf('Red/M')]);
    expect(await variants.saleVariant('p1', idOf('Red/M'))).toEqual({ kind: 'unavailable' });
    expect(await variants.saleVariant('p2', idOf('Navy/M'))).toEqual({ kind: 'unavailable' });
    expect(await variants.saleVariant('p2', null)).toEqual({ kind: 'none' });
  });
});

const withPhoto = (imageId: string) => ({
  variantAxes: [{ name: 'Color Family', options: [{ value: 'Navy', imageId }] }],
});

describe('ProductService with variants', () => {
  function service() {
    const { store: variantStore, variants } = build();
    const store = new FakeProductStore();
    const media = new FakeMediaLookup();
    const products = new ProductService(
      fakeDataSource(),
      store as never,
      fakeConfig({}),
      {
        get: async () => businessRow({ id: BUSINESS, status: 'published', locationId: null }),
        configContext: async () => ({}),
      } as never,
      media as never,
      new ProductEvents(new FakeEventBus() as never),
      new FakeAudit() as never,
      new FakeCategories() as never,
      undefined,
      variants,
    );
    return { products, store, variantStore, media };
  }

  it('creates a dress with 12 combinations and the lowest price as its own', async () => {
    const { products, variantStore } = service();
    const created = await products.create(
      BUSINESS,
      {
        name: 'Haltered maxi dress',
        priceMinor: 1,
        variantAxes: DRESS_AXES,
        variants: DRESS_PRICES,
      },
      ACTOR,
    );
    expect(created.priceMinor).toBe('100000');
    expect(created.stockStatus).toBe('in_stock');
    expect(variantStore.rows.filter((row) => row.productId === created.id)).toHaveLength(12);
  });

  it('keeps the product’s price on its lowest combination when an edit sends a price', async () => {
    const { products, store } = service();
    const created = await products.create(
      BUSINESS,
      { name: 'Haltered maxi dress', variantAxes: DRESS_AXES, variants: DRESS_PRICES },
      ACTOR,
    );
    const updated = await products.update(created.id, { priceMinor: 5 }, ACTOR);
    expect(updated.priceMinor).toBe('100000');

    // Every size but XL sells out: the product is out of stock only when all are.
    const soldOut = await products.update(
      created.id,
      {
        variants: DRESS_PRICES.map((row) => ({
          options: row.options,
          stockStatus: 'out_of_stock',
        })),
      },
      ACTOR,
    );
    expect(soldOut.stockStatus).toBe('out_of_stock');
    expect(store.products.get(created.id)?.stockStatus).toBe('out_of_stock');
  });

  it('refuses a variant photo that is not one of the product’s, and takes one that is', async () => {
    const { products, store, media, variantStore } = service();
    store.put(productRow({ id: 'p1', businessId: BUSINESS }));
    const OWN = '33333333-3333-4333-8333-333333333333';
    media.give(PRODUCT_OWNER_TYPE, 'p1', [OWN]);

    await expect(
      products.update('p1', withPhoto('99999999-9999-4999-8999-999999999999'), ACTOR),
    ).rejects.toMatchObject({ reason: 'unknown_image' });
    expect(variantStore.writes).toEqual([]);

    await products.update('p1', withPhoto(OWN), ACTOR);
    expect(variantStore.axes.get('p1')?.[0]?.options[0]?.imageId).toBe(OWN);
  });

  it('reads "from" for a page of cards', async () => {
    const { products, variantStore: variants } = service();
    const created = await products.create(
      BUSINESS,
      { name: 'Galaxy S24+', variantAxes: [axis('Storage Capacity', ['256GB'])] },
      ACTOR,
    );
    expect(await variants.withVariants([created.id, 'other'])).toEqual(new Set([created.id]));
  });
});
