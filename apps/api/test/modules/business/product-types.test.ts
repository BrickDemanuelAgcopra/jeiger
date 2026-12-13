/**
 * `ProductTypeService` and its place in `ProductService` — TASK-292
 * (`BIZ-12` A, PDD §8.15).
 *
 * What a fake store can prove: which types a category offers (its own and its
 * root's), a write planned and refused before the transaction (a type not
 * offered, a bad value at its field path, a required field on a live product),
 * the answers replaced as a set, a changed type dropping the old answers, and
 * publishing refused while a required field is empty while a draft saves
 * half-filled. The SQL is the integration suite's.
 *
 * TASK-293 (`BIZ-12` B) adds the unit price inputs to the same plan: stored,
 * cleared, read back, and refused as `unit_family_mismatch` across families.
 */

import { describe, expect, it } from 'vitest';
import type { ProductSpecValue, ProductType, ProductUnitPricing } from '@jeiger/contracts';

import { ProductEvents } from '../../../src/modules/business/products/product.events.js';
import { ProductService } from '../../../src/modules/business/products/product.service.js';
import {
  ProductSpecRejectedError,
  ProductTypeService,
} from '../../../src/modules/business/products/product-type.service.js';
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

const SARDINES: ProductType = {
  id: 'type-sardines',
  key: 'canned_fish_seafood',
  label: 'Canned Fish & Seafood',
  path: null,
  kind: 'goods',
  suggestedAxes: [],
  status: 'active',
  position: 0,
  // Linked to the root: every kind under it offers it.
  categoryIds: ['root-cat'],
  fields: [
    {
      id: 'f-brand',
      key: 'brand',
      label: 'Brand',
      input: 'text',
      units: [],
      options: [],
      allowCustom: false,
      required: true,
      position: 0,
    },
    {
      id: 'f-weight',
      key: 'net_weight',
      label: 'Net weight',
      input: 'quantity',
      units: ['g', 'kg'],
      options: [],
      allowCustom: false,
      required: false,
      position: 1,
    },
  ],
};

const PHONES: ProductType = {
  ...SARDINES,
  id: 'type-phones',
  key: 'smartphones',
  label: 'Smartphones',
  categoryIds: ['cat'],
  fields: [
    { ...SARDINES.fields[0]!, id: 'f-model', key: 'model', label: 'Model', required: false },
  ],
};

const DISABLED: ProductType = { ...SARDINES, id: 'type-off', key: 'off', status: 'disabled' };

/** The store's methods over three maps, recording each write. */
class FakeTypeStore {
  readonly types = new Map([SARDINES, PHONES, DISABLED].map((type) => [type.id, type]));
  readonly productTypes = new Map<string, string | null>();
  readonly values = new Map<string, Map<string, ProductSpecValue>>();
  readonly pricing = new Map<string, ProductUnitPricing>();
  readonly writes: string[] = [];

  async unitPricingFor(productIds: readonly string[]) {
    return new Map(
      productIds.flatMap((id) => {
        const held = this.pricing.get(id);
        return held === undefined ? [] : [[id, held] as const];
      }),
    );
  }

  async setUnitPricing(productId: string, pricing: ProductUnitPricing | null) {
    this.writes.push(pricing === null ? 'pricing:null' : 'pricing');
    if (pricing === null) this.pricing.delete(productId);
    else this.pricing.set(productId, pricing);
  }

  async list(filter: { categoryIds?: readonly string[]; status?: string }) {
    return [...this.types.values()].filter(
      (type) =>
        (filter.status === undefined || type.status === filter.status) &&
        (filter.categoryIds === undefined ||
          type.categoryIds.some((id) => filter.categoryIds?.includes(id))),
    );
  }

  async findById(id: string) {
    return this.types.get(id);
  }

  async typeOfProduct(productId: string) {
    return this.productTypes.get(productId) ?? null;
  }

  async setProductType(productId: string, typeId: string | null) {
    this.writes.push(`type:${typeId ?? 'null'}`);
    this.productTypes.set(productId, typeId);
  }

  async valuesFor(productId: string) {
    const held = this.values.get(productId) ?? new Map<string, ProductSpecValue>();
    const fields = [...this.types.values()].flatMap((type) => type.fields);
    return [...held].map(([fieldId, value]) => ({
      fieldId,
      key: fields.find((field) => field.id === fieldId)?.key ?? fieldId,
      value,
    }));
  }

  async replaceValues(productId: string, values: { fieldId: string; value: ProductSpecValue }[]) {
    this.writes.push('replace');
    this.values.set(productId, new Map(values.map((entry) => [entry.fieldId, entry.value])));
  }

  async dropValuesOutside(productId: string, typeId: string | null) {
    this.writes.push('drop');
    const keep = new Set(
      typeId === null ? [] : (this.types.get(typeId)?.fields.map((field) => field.id) ?? []),
    );
    const held = this.values.get(productId) ?? new Map();
    this.values.set(productId, new Map([...held].filter(([fieldId]) => keep.has(fieldId))));
  }
}

function build() {
  const store = new FakeTypeStore();
  const categories = new FakeCategories();
  const types = new ProductTypeService(store as never, categories as never);
  return { store, types };
}

async function refusal(work: () => Promise<unknown>): Promise<ProductSpecRejectedError> {
  try {
    await work();
  } catch (error) {
    if (error instanceof ProductSpecRejectedError) return error;
    throw error;
  }
  throw new Error('Expected a refusal.');
}

const fieldsOf = (error: ProductSpecRejectedError) =>
  (error.getResponse() as { fieldErrors: { field: string; code: string }[] }).fieldErrors.map(
    (entry) => `${entry.field}:${entry.code}`,
  );

const plan = (overrides: Partial<Parameters<ProductTypeService['plan']>[0]> = {}) => ({
  productId: 'p1',
  categoryId: 'kind-cat',
  categoryChanged: false,
  productTypeId: undefined,
  specs: undefined,
  forPublish: false,
  ...overrides,
});

describe('the types a category offers', () => {
  it('offers a kind the types linked to it and to its root', async () => {
    const { types } = build();
    expect((await types.list('kind-cat')).map((type) => type.key)).toEqual(['canned_fish_seafood']);
    expect((await types.list('cat')).map((type) => type.key)).toEqual(['smartphones']);
  });

  it('offers nothing for a category that does not exist, and every active type with none', async () => {
    const { types } = build();
    expect(await types.list('no-such-category')).toEqual([]);
    expect((await types.list()).map((type) => type.key)).toEqual([
      'canned_fish_seafood',
      'smartphones',
    ]);
  });
});

describe('planning a write', () => {
  it('refuses a type not offered for the category, a disabled one and one with no category', async () => {
    const { types } = build();
    for (const input of [
      plan({ productTypeId: 'type-phones' }),
      plan({ productTypeId: 'type-off' }),
      plan({ productTypeId: 'no-such-type' }),
      plan({ productTypeId: 'type-sardines', categoryId: null }),
    ]) {
      // oxlint-disable-next-line no-await-in-loop -- one refusal per case, read in turn
      const error = await refusal(() => types.plan(input));
      expect(error.reason).toBe('unknown_product_type');
      expect(fieldsOf(error)).toEqual(['productTypeId:unknown_product_type']);
    }
  });

  it('refuses a category change that leaves the product’s type unoffered', async () => {
    const { types, store } = build();
    store.productTypes.set('p1', 'type-sardines');
    const error = await refusal(() =>
      types.plan(plan({ categoryId: 'cat', categoryChanged: true })),
    );
    expect(error.reason).toBe('unknown_product_type');
  });

  it('refuses a bad value at its own field path, as a 422', async () => {
    const { types } = build();
    const error = await refusal(() =>
      types.plan(
        plan({ productTypeId: 'type-sardines', specs: { net_weight: { amount: 1, unit: 'ml' } } }),
      ),
    );
    expect(error.getStatus()).toBe(422);
    expect(error.reason).toBe('spec_invalid');
    expect(fieldsOf(error)).toEqual(['specs.net_weight:spec_invalid']);
  });

  it('refuses a malformed set before checking it against the fields', async () => {
    const { types } = build();
    const error = await refusal(() =>
      types.plan(plan({ productTypeId: 'type-sardines', specs: { 'Bad Key': 'x' } })),
    );
    expect(error.reason).toBe('spec_invalid');
  });

  it('saves a draft half-filled, and maps each answer to its field', async () => {
    const { types } = build();
    const planned = await types.plan(
      plan({
        productTypeId: 'type-sardines',
        specs: { net_weight: { amount: 155, unit: 'g' }, brand: '' },
      }),
    );
    expect(planned).toEqual({
      productTypeId: 'type-sardines',
      typeChanged: true,
      values: [{ fieldId: 'f-weight', value: { amount: 155, unit: 'g' } }],
    });
  });

  it('refuses a live product’s write that leaves a required field empty', async () => {
    const { types } = build();
    const error = await refusal(() =>
      types.plan(
        plan({
          productTypeId: 'type-sardines',
          specs: { net_weight: { amount: 155, unit: 'g' } },
          forPublish: true,
        }),
      ),
    );
    expect(error.reason).toBe('spec_required');
    expect(fieldsOf(error)).toEqual(['specs.brand:spec_required']);
    expect(error.message).toContain('Brand');
  });

  it('checks a live product’s held answers when the write sends none', async () => {
    const { types, store } = build();
    store.productTypes.set('p1', 'type-sardines');
    store.values.set('p1', new Map([['f-brand', '555']]));
    await expect(types.plan(plan({ forPublish: true }))).resolves.toEqual({
      productTypeId: 'type-sardines',
      typeChanged: false,
    });
  });
});

describe('applying a plan and publishing', () => {
  it('replaces the answers as a set', async () => {
    const { types, store } = build();
    store.productTypes.set('p1', 'type-sardines');
    store.values.set('p1', new Map<string, ProductSpecValue>([['f-brand', 'Old']]));
    const planned = await types.plan(plan({ specs: { net_weight: { amount: 1, unit: 'kg' } } }));
    await types.apply({} as never, 'p1', planned);
    expect(store.writes).toEqual(['replace']);
    expect([...(store.values.get('p1') ?? [])]).toEqual([['f-weight', { amount: 1, unit: 'kg' }]]);
  });

  it('drops the old type’s answers when the type changes and no answers are sent', async () => {
    const { types, store } = build();
    store.productTypes.set('p1', 'type-sardines');
    store.values.set('p1', new Map<string, ProductSpecValue>([['f-brand', '555']]));
    const planned = await types.plan(plan({ productTypeId: null }));
    await types.apply({} as never, 'p1', planned);
    expect(store.writes).toEqual(['type:null', 'drop']);
    expect(store.values.get('p1')?.size).toBe(0);
  });

  it('refuses publishing while a required field is empty, and allows it once filled', async () => {
    const { types, store } = build();
    store.productTypes.set('p1', 'type-sardines');
    const error = await refusal(() => types.assertPublishable('p1'));
    expect(error.reason).toBe('spec_required');
    expect(fieldsOf(error)).toEqual(['specs.brand:spec_required']);

    store.values.set('p1', new Map<string, ProductSpecValue>([['f-brand', '555']]));
    await expect(types.assertPublishable('p1')).resolves.toBeUndefined();
  });

  it('lets a product with no type publish', async () => {
    const { types } = build();
    await expect(types.assertPublishable('untyped')).resolves.toBeUndefined();
  });

  it('reads the answered fields in field order, with a select’s labels', async () => {
    const { types, store } = build();
    store.productTypes.set('p1', 'type-sardines');
    store.values.set(
      'p1',
      new Map<string, ProductSpecValue>([
        ['f-weight', { amount: 155, unit: 'g' }],
        ['f-brand', '555'],
      ]),
    );
    const read = await types.specsFor('p1');
    expect(read.productTypeId).toBe('type-sardines');
    expect(read.specs.map((spec) => spec.key)).toEqual(['brand', 'net_weight']);
    expect(read.specs[0]).toEqual({
      key: 'brand',
      label: 'Brand',
      input: 'text',
      value: '555',
      valueLabels: [],
    });
  });
});

describe('ProductService with product types', () => {
  class FakeBusinesses {
    readonly listing = businessRow({ id: BUSINESS, status: 'published', locationId: null });
    async get() {
      return this.listing;
    }
    async configContext() {
      return {};
    }
  }

  function service() {
    const { store: typeStore, types } = build();
    const store = new FakeProductStore();
    const products = new ProductService(
      fakeDataSource(),
      store as never,
      fakeConfig({}),
      new FakeBusinesses() as never,
      new FakeMediaLookup() as never,
      new ProductEvents(new FakeEventBus() as never),
      new FakeAudit() as never,
      new FakeCategories() as never,
      types,
    );
    return { products, store, typeStore };
  }

  it('creates a draft with a type and half its answers', async () => {
    const { products, typeStore } = service();
    const created = await products.create(
      BUSINESS,
      {
        name: '555 Sardines',
        categoryId: 'kind-cat',
        productTypeId: 'type-sardines',
        specs: { net_weight: { amount: 155, unit: 'g' } },
      },
      ACTOR,
    );
    expect(created.status).toBe('draft');
    expect(typeStore.productTypes.get(created.id)).toBe('type-sardines');
    expect(typeStore.values.get(created.id)?.get('f-weight')).toEqual({ amount: 155, unit: 'g' });
  });

  it('refuses to publish while a required field is empty, and writes nothing', async () => {
    const { products, store, typeStore } = service();
    const row = store.put(
      productRow({ id: 'p1', businessId: BUSINESS, categoryId: 'kind-cat', status: 'draft' }),
    );
    typeStore.productTypes.set(row.id, 'type-sardines');

    const error = await refusal(() => products.setStatus(row.id, 'active', ACTOR));
    expect(error.reason).toBe('spec_required');
    expect(store.products.get(row.id)?.status).toBe('draft');
  });

  it('refuses a bad value before the transaction opens', async () => {
    const { products, store, typeStore } = service();
    const row = store.put(productRow({ id: 'p1', businessId: BUSINESS, categoryId: 'kind-cat' }));
    typeStore.productTypes.set(row.id, 'type-sardines');

    const error = await refusal(() => products.update(row.id, { specs: { brand: 42 } }, ACTOR));
    expect(fieldsOf(error)).toEqual(['specs.brand:spec_invalid']);
    expect(typeStore.writes).toEqual([]);
  });
});

describe('the unit price inputs (TASK-293)', () => {
  const SARDINE_PRICING: ProductUnitPricing = {
    measure: { value: 155, unit: 'g' },
    base: { value: 100, unit: 'g' },
  };

  it('plans and writes "Contains" and "Price per" without asking for the specifications', async () => {
    const { types, store } = build();
    store.productTypes.set('p1', 'type-sardines');
    const planned = await types.plan(plan({ unitPricing: SARDINE_PRICING }));
    expect(planned.unitPricing).toEqual(SARDINE_PRICING);
    await types.apply({} as never, 'p1', planned);
    expect(store.writes).toEqual(['pricing']);
    expect(store.pricing.get('p1')).toEqual(SARDINE_PRICING);
  });

  it('clears them with null and keeps them when the write leaves them out', async () => {
    const { types, store } = build();
    store.pricing.set('p1', SARDINE_PRICING);
    await types.apply({} as never, 'p1', await types.plan(plan()));
    expect(store.pricing.get('p1')).toEqual(SARDINE_PRICING);
    await types.apply({} as never, 'p1', await types.plan(plan({ unitPricing: null })));
    expect(store.writes).toEqual(['pricing:null']);
    expect(store.pricing.has('p1')).toBe(false);
  });

  it('refuses grams priced per millilitre as unit_family_mismatch at base.unit', async () => {
    const { types, store } = build();
    const error = await refusal(() =>
      types.plan(
        plan({
          unitPricing: { measure: { value: 155, unit: 'g' }, base: { value: 100, unit: 'ml' } },
        }),
      ),
    );
    expect(error.reason).toBe('unit_family_mismatch');
    expect(error.getStatus()).toBe(422);
    expect(fieldsOf(error)).toEqual(['unitPricing.base.unit:unit_family_mismatch']);
    expect(store.writes).toEqual([]);
  });

  it('refuses a malformed value as unit_pricing_invalid', async () => {
    const { types } = build();
    const error = await refusal(() =>
      types.plan(
        plan({
          unitPricing: { measure: { value: 0, unit: 'g' }, base: { value: 100, unit: 'g' } },
        }),
      ),
    );
    expect(error.reason).toBe('unit_pricing_invalid');
    expect(fieldsOf(error)).toEqual(['unitPricing.measure.value:unit_pricing_invalid']);
  });

  it('reads them back on a single read, with or without a type', async () => {
    const { types, store } = build();
    store.pricing.set('p1', SARDINE_PRICING);
    expect((await types.specsFor('p1')).unitPricing).toEqual(SARDINE_PRICING);
    store.productTypes.set('p1', 'type-sardines');
    expect((await types.specsFor('p1')).unitPricing).toEqual(SARDINE_PRICING);
    expect((await types.specsFor('p2')).unitPricing).toBeNull();
  });

  it('ProductService saves them on an update that sends nothing else', async () => {
    const { store: typeStore, types } = build();
    const store = new FakeProductStore();
    const products = new ProductService(
      fakeDataSource(),
      store as never,
      fakeConfig({}),
      {
        get: async () => businessRow({ id: BUSINESS, status: 'published', locationId: null }),
        configContext: async () => ({}),
      } as never,
      new FakeMediaLookup() as never,
      new ProductEvents(new FakeEventBus() as never),
      new FakeAudit() as never,
      new FakeCategories() as never,
      types,
    );
    const row = store.put(productRow({ id: 'p1', businessId: BUSINESS, categoryId: 'kind-cat' }));
    typeStore.productTypes.set(row.id, 'type-sardines');

    await products.update(row.id, { unitPricing: SARDINE_PRICING }, ACTOR);
    expect(typeStore.pricing.get(row.id)).toEqual(SARDINE_PRICING);
  });
});
