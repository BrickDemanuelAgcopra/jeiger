/**
 * Product types and specifications against PostgreSQL — TASK-292 (`BIZ-12` A,
 * PDD §8.15).
 *
 * Every migration applied, so the seed ran against Yelp's product tree: the
 * sardines, dress and phone types carry their own fields and links; a type a
 * root links is found from its kind; the store replaces a product's answers as
 * a set, drops an old type's answers, keeps the column behind `ON DELETE SET
 * NULL` and the answers behind `ON DELETE CASCADE`; the CHECKs refuse an
 * unknown input and a quantity with no units; and a seeded re-run keeps an
 * administrator's edits. TASK-293: the unit price columns round-trip through
 * the store and their CHECKs refuse two families, half a set, a zero and an
 * unknown unit.
 */

import { randomUUID } from 'node:crypto';

import { DataSource } from 'typeorm';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { dataSourceOptionsFrom } from '../../src/infra/database/data-source.options.js';
import { ProductTypeStore } from '../../src/modules/business/products/product-type.store.js';
import { insertProductTypeDefaults } from '../../src/modules/business/products/seed/product-type-defaults.js';
import { applyFullSchema } from './support/full-schema.js';

describe('product types and specifications', () => {
  let dataSource: DataSource;
  let store: ProductTypeStore;
  let business = '';

  async function categoryId(root: string, kind: string | null): Promise<string> {
    const rows = (await dataSource.query(
      kind === null
        ? `SELECT id FROM categories WHERE kind = 'product' AND parent_id IS NULL AND slug = $1`
        : `SELECT c.id FROM categories c JOIN categories r ON r.id = c.parent_id
            WHERE c.kind = 'product' AND r.parent_id IS NULL AND r.slug = $1 AND c.slug = $2`,
      kind === null ? [root] : [root, kind],
    )) as { id: string }[];
    const id = rows[0]?.id;
    if (id === undefined) throw new Error(`no product category ${root}/${kind ?? ''}`);
    return id;
  }

  async function typeByKey(key: string) {
    const all = await store.list({});
    const type = all.find((candidate) => candidate.key === key);
    if (type === undefined) throw new Error(`no type ${key}`);
    return type;
  }

  async function product(): Promise<string> {
    const rows = (await dataSource.query(
      `INSERT INTO products (business_id, slug, name, currency)
       VALUES ($1, $2, $2, 'PHP') RETURNING id`,
      [business, `p-${randomUUID().slice(0, 8)}`],
    )) as { id: string }[];
    return rows[0]?.id ?? '';
  }

  beforeAll(async () => {
    await applyFullSchema();
    dataSource = new DataSource(
      dataSourceOptionsFrom({
        DATABASE_URL: process.env['DATABASE_URL'] ?? '',
        DATABASE_POOL_MAX: 2,
        OTEL_SERVICE_NAME: 'jeiger-api-integration',
      }),
    );
    await dataSource.initialize();
    store = new ProductTypeStore(dataSource);

    const country = randomUUID();
    // A user-assigned ISO code (QM–QZ), never a real country's.
    await dataSource.query(
      `INSERT INTO locations (id, kind, name, slug, code)
       VALUES ($1, 'country', 'Spec Land', $2, 'QT')`,
      [country, `spec-land-${country.slice(0, 8)}`],
    );
    business = randomUUID();
    await dataSource.query(
      `INSERT INTO businesses (id, slug, name, status, location_id)
       VALUES ($1, $2, 'Sari-sari 292', 'published', $3)`,
      [business, `sari-sari-292-${business.slice(0, 8)}`, country],
    );
  }, 240_000);

  afterAll(async () => {
    await dataSource.query(`DELETE FROM products WHERE business_id = $1`, [business]);
    await dataSource.destroy();
  });

  it('seeds the sardines, dress and phone types with their own fields, in order', async () => {
    const sardines = await typeByKey('canned_fish_seafood');
    const dresses = await typeByKey('dresses');
    const phones = await typeByKey('smartphones');

    expect(sardines.fields.map((field) => field.key)).toEqual([
      'brand',
      'seafood_variety',
      'net_weight',
      'packaging_type',
      'storage_type',
      'pack_type',
      'dietary_claims',
      'expiry_date',
      'whats_in_the_box',
    ]);
    expect(sardines.fields.find((field) => field.key === 'net_weight')?.units).toEqual(['g', 'kg']);
    expect(dresses.fields.map((field) => field.key)).toContain('dress_length');
    expect(dresses.suggestedAxes).toEqual(['Color Family', 'Size']);
    expect(phones.fields.filter((field) => field.required).map((field) => field.key)).toEqual([
      'brand',
      'storage',
    ]);
    expect((await typeByKey('barber_salon_services')).kind).toBe('service');
    expect((await store.list({})).length).toBe(10);
  });

  it('links each type to its product categories, a root covering its kinds', async () => {
    const grocery = await categoryId('food-drink', 'grocery');
    const restaurants = await categoryId('restaurants', null);
    const phonesShop = await categoryId('shopping', 'mobilephones');

    expect((await store.list({ categoryIds: [grocery] })).map((type) => type.key)).toContain(
      'canned_fish_seafood',
    );
    expect((await store.list({ categoryIds: [phonesShop] })).map((type) => type.key)).toEqual([
      'smartphones',
    ]);
    // A Filipino restaurant's lechon: offered through the Restaurants root.
    const filipino = await categoryId('restaurants', 'filipino');
    const offered = await store.list({ categoryIds: [filipino, restaurants] });
    expect(offered.map((type) => type.key)).toContain('prepared_food');
  });

  it('replaces a product’s answers as a set, and drops an old type’s answers', async () => {
    const sardines = await typeByKey('canned_fish_seafood');
    const phones = await typeByKey('smartphones');
    const brand = sardines.fields.find((field) => field.key === 'brand')?.id ?? '';
    const weight = sardines.fields.find((field) => field.key === 'net_weight')?.id ?? '';
    const id = await product();

    await store.setProductType(id, sardines.id);
    await store.replaceValues(id, [
      { fieldId: brand, value: '555' },
      { fieldId: weight, value: { amount: 155, unit: 'g' } },
    ]);
    expect(await store.typeOfProduct(id)).toBe(sardines.id);
    expect((await store.valuesFor(id)).map((entry) => [entry.key, entry.value]).toSorted()).toEqual(
      [
        ['brand', '555'],
        ['net_weight', { amount: 155, unit: 'g' }],
      ],
    );

    await store.replaceValues(id, [{ fieldId: brand, value: 'Ligo' }]);
    expect((await store.valuesFor(id)).map((entry) => entry.value)).toEqual(['Ligo']);

    await store.setProductType(id, phones.id);
    await store.dropValuesOutside(id, phones.id);
    expect(await store.valuesFor(id)).toEqual([]);
  });

  it('erases the answers with the product, and keeps a product whose type is removed', async () => {
    const id = await product();
    const type = await dataSource.query(
      `INSERT INTO product_types (key, label) VALUES ($1, 'Temporary') RETURNING id`,
      [`temp_${randomUUID().slice(0, 8).replaceAll('-', '')}`],
    );
    const typeId = (type as { id: string }[])[0]?.id ?? '';
    const field = (await dataSource.query(
      `INSERT INTO product_spec_fields (product_type_id, key, label, input)
       VALUES ($1, 'note', 'Note', 'text') RETURNING id`,
      [typeId],
    )) as { id: string }[];
    await store.setProductType(id, typeId);
    await store.replaceValues(id, [{ fieldId: field[0]?.id ?? '', value: 'x' }]);

    await dataSource.query(`DELETE FROM product_types WHERE id = $1`, [typeId]);
    expect(await store.typeOfProduct(id)).toBe(null);
    expect(await store.valuesFor(id)).toEqual([]);

    const other = await product();
    const sardines = await typeByKey('canned_fish_seafood');
    await store.setProductType(other, sardines.id);
    await store.replaceValues(other, [{ fieldId: sardines.fields[0]?.id ?? '', value: '555' }]);
    await dataSource.query(`DELETE FROM products WHERE id = $1`, [other]);
    const left = (await dataSource.query(
      `SELECT count(*)::int AS n FROM product_spec_values WHERE product_id = $1`,
      [other],
    )) as { n: number }[];
    expect(left[0]?.n).toBe(0);
  });

  it('refuses an unknown input and a quantity with no units', async () => {
    const sardines = await typeByKey('canned_fish_seafood');
    await expect(
      dataSource.query(
        `INSERT INTO product_spec_fields (product_type_id, key, label, input)
         VALUES ($1, 'colour', 'Colour', 'colour_picker')`,
        [sardines.id],
      ),
    ).rejects.toThrow(/product_spec_fields_input_check/u);
    await expect(
      dataSource.query(
        `INSERT INTO product_spec_fields (product_type_id, key, label, input)
         VALUES ($1, 'size', 'Size', 'quantity')`,
        [sardines.id],
      ),
    ).rejects.toThrow(/product_spec_fields_units_check/u);
  });

  it('stores, reads and clears the unit price inputs, and the CHECKs refuse a bad set (TASK-293)', async () => {
    const id = await product();
    const sardines = {
      measure: { value: 155, unit: 'g' as const },
      base: { value: 100, unit: 'g' as const },
    };
    await store.setUnitPricing(id, sardines);
    expect((await store.unitPricingFor([id])).get(id)).toEqual(sardines);

    const litre = {
      measure: { value: 1.5, unit: 'l' as const },
      base: { value: 100, unit: 'ml' as const },
    };
    await store.setUnitPricing(id, litre);
    expect((await store.unitPricingFor([id])).get(id)).toEqual(litre);

    await store.setUnitPricing(id, null);
    expect((await store.unitPricingFor([id])).has(id)).toBe(false);

    const write = (values: unknown[]) =>
      dataSource.query(
        `UPDATE products SET unit_measure_value = $2, unit_measure_unit = $3,
                unit_base_value = $4, unit_base_unit = $5 WHERE id = $1`,
        [id, ...values],
      );
    // Grams priced per millilitre: two families.
    await expect(write([155, 'g', 100, 'ml'])).rejects.toThrow(/products_unit_pricing_check/u);
    // Half a set, and a zero.
    await expect(write([155, 'g', null, null])).rejects.toThrow(/products_unit_pricing_check/u);
    await expect(write([0, 'g', 100, 'g'])).rejects.toThrow(/products_unit_pricing_check/u);
    // A unit outside the catalogue.
    await expect(write([12, 'oz', 100, 'g'])).rejects.toThrow(/products_unit_measure_unit_check/u);
  });

  it('stores, reads and clears a service’s terms, and the CHECKs refuse a bad set (TASK-296)', async () => {
    const id = await product();
    const haircut = {
      durationMinutes: 30,
      durationMaxMinutes: 60,
      priceType: 'range' as const,
      priceMaxMinor: 80_000,
    };
    await store.setServiceTerms(id, haircut);
    expect((await store.serviceTermsFor([id])).get(id)).toEqual(haircut);

    await store.setServiceTerms(id, null);
    expect((await store.serviceTermsFor([id])).has(id)).toBe(false);

    const write = (values: unknown[]) =>
      dataSource.query(
        `UPDATE products SET duration_minutes = $2, duration_max_minutes = $3,
                price_type = $4, price_max_minor = $5 WHERE id = $1`,
        [id, ...values],
      );
    // A maximum on a fixed price, and a range with none.
    await expect(write([45, null, 'fixed', 900])).rejects.toThrow(/products_price_max_check/u);
    await expect(write([45, null, 'range', null])).rejects.toThrow(/products_price_max_check/u);
    // A duration without a price type, one too short, and a longer end below the shorter.
    await expect(write([45, null, null, null])).rejects.toThrow(/products_service_terms_check/u);
    await expect(write([2, null, 'fixed', null])).rejects.toThrow(/products_duration_check/u);
    await expect(write([60, 30, 'fixed', null])).rejects.toThrow(/products_duration_max_check/u);
    // A price type outside the catalogue.
    await expect(write([45, null, 'hourly', null])).rejects.toThrow(/products_price_type_check/u);
  });

  it('keeps an administrator’s edits when the seed runs again', async () => {
    await dataSource.query(
      `UPDATE product_types SET label = 'Sardinas y más' WHERE key = 'canned_fish_seafood'`,
    );
    const sardines = await typeByKey('canned_fish_seafood');
    await dataSource.query(
      `UPDATE product_spec_fields SET required = true, label = 'Marca'
        WHERE product_type_id = $1 AND key = 'net_weight'`,
      [sardines.id],
    );
    const before = await store.list({});

    await insertProductTypeDefaults(dataSource.manager);

    const after = await typeByKey('canned_fish_seafood');
    expect(after.label).toBe('Sardinas y más');
    const weight = after.fields.find((field) => field.key === 'net_weight');
    expect(weight?.label).toBe('Marca');
    expect(weight?.required).toBe(true);
    expect((await store.list({})).length).toBe(before.length);
  });
});
