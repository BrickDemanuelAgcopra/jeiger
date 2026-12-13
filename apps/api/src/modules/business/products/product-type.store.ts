/**
 * Every statement on the product-type tables, on `products.product_type_id`
 * (TASK-292 · `BIZ-12` A, PDD §8.15) and on the unit price columns
 * `products.unit_measure_*` / `unit_base_*` (TASK-293 · `BIZ-12` B), and on a
 * service's `products.duration_*` / `price_type` / `price_max_minor` (TASK-296 ·
 * `BIZ-12` E).
 *
 * Explicit SQL rather than entities, for one reason: `ProductRow` maps none of
 * these columns, so every suite that hand-lists the product migrations keeps
 * loading `ProductRow` against a table without them. They are read and written
 * here and nowhere else; every value is a bind parameter, and every
 * method takes an `EntityManager` so a write joins the product's transaction.
 */

import { Injectable } from '@nestjs/common';
import { InjectDataSource } from '@nestjs/typeorm';
import { DataSource, type EntityManager } from 'typeorm';
import type {
  ProductSpecField,
  ProductSpecInput,
  ProductSpecOption,
  ProductSpecValue,
  ProductPriceType,
  ProductServiceTerms,
  ProductType,
  ProductTypeKind,
  ProductTypeStatus,
  ProductUnit,
  ProductUnitPricing,
} from '@jeiger/contracts';

interface TypeRow {
  id: string;
  key: string;
  label: string;
  path: string | null;
  kind: ProductTypeKind;
  suggested_axes: string[];
  status: ProductTypeStatus;
  position: number;
}

interface FieldRow {
  id: string;
  product_type_id: string;
  key: string;
  label: string;
  input: ProductSpecInput;
  units: string[];
  options: ProductSpecOption[];
  allow_custom: boolean;
  required: boolean;
  position: number;
}

interface UnitPricingRow {
  id: string;
  unit_measure_value: string | null;
  unit_measure_unit: ProductUnit | null;
  unit_base_value: string | null;
  unit_base_unit: ProductUnit | null;
}

/** `numeric` arrives as text; the CHECK makes the four all set or all null. */
function toUnitPricing(row: UnitPricingRow): ProductUnitPricing | null {
  if (
    row.unit_measure_value === null ||
    row.unit_measure_unit === null ||
    row.unit_base_value === null ||
    row.unit_base_unit === null
  ) {
    return null;
  }
  return {
    measure: { value: Number(row.unit_measure_value), unit: row.unit_measure_unit },
    base: { value: Number(row.unit_base_value), unit: row.unit_base_unit },
  };
}

interface ServiceTermsRow {
  id: string;
  duration_minutes: number | null;
  duration_max_minutes: number | null;
  price_type: ProductPriceType | null;
  /** `bigint` arrives as text. */
  price_max_minor: string | null;
}

/** The CHECKs make a duration and a price type set together or not at all. */
function toServiceTerms(row: ServiceTermsRow): ProductServiceTerms | null {
  if (row.duration_minutes === null || row.price_type === null) return null;
  return {
    durationMinutes: row.duration_minutes,
    durationMaxMinutes: row.duration_max_minutes,
    priceType: row.price_type,
    priceMaxMinor: row.price_max_minor === null ? null : Number(row.price_max_minor),
  };
}

/** One stored answer, with the key of the field it answers. */
export interface StoredSpecValue {
  readonly fieldId: string;
  readonly key: string;
  readonly value: ProductSpecValue;
}

@Injectable()
export class ProductTypeStore {
  constructor(@InjectDataSource() private readonly dataSource: DataSource) {}

  private manager(manager?: EntityManager): EntityManager {
    return manager ?? this.dataSource.manager;
  }

  /**
   * Types with their links and fields. `categoryIds` narrows to the types linked
   * to any of them; `status` to one status. Ordered by position, then label.
   */
  async list(
    filter: { readonly categoryIds?: readonly string[]; readonly status?: ProductTypeStatus },
    manager?: EntityManager,
  ): Promise<ProductType[]> {
    const types = (await this.manager(manager).query(
      `SELECT id, key, label, path, kind, suggested_axes, status, position
         FROM product_types t
        WHERE ($1::text IS NULL OR t.status = $1)
          AND ($2::uuid[] IS NULL OR EXISTS (
                SELECT 1 FROM product_type_categories l
                 WHERE l.product_type_id = t.id AND l.category_id = ANY($2::uuid[])))
        ORDER BY position, label`,
      [filter.status ?? null, filter.categoryIds === undefined ? null : [...filter.categoryIds]],
    )) as TypeRow[];
    return this.assemble(types, manager);
  }

  async findById(id: string, manager?: EntityManager): Promise<ProductType | undefined> {
    const types = (await this.manager(manager).query(
      `SELECT id, key, label, path, kind, suggested_axes, status, position
         FROM product_types WHERE id = $1`,
      [id],
    )) as TypeRow[];
    return (await this.assemble(types, manager))[0];
  }

  private async assemble(types: TypeRow[], manager?: EntityManager): Promise<ProductType[]> {
    if (types.length === 0) return [];
    const ids = types.map((type) => type.id);
    const [links, fields] = await Promise.all([
      this.manager(manager).query(
        `SELECT product_type_id, category_id FROM product_type_categories
          WHERE product_type_id = ANY($1::uuid[]) ORDER BY category_id`,
        [ids],
      ) as Promise<{ product_type_id: string; category_id: string }[]>,
      this.manager(manager).query(
        `SELECT id, product_type_id, key, label, input, units, options, allow_custom, required,
                position
           FROM product_spec_fields
          WHERE product_type_id = ANY($1::uuid[])
          ORDER BY position, key`,
        [ids],
      ) as Promise<FieldRow[]>,
    ]);

    return types.map((type) => ({
      id: type.id,
      key: type.key,
      label: type.label,
      path: type.path,
      kind: type.kind,
      suggestedAxes: type.suggested_axes,
      status: type.status,
      position: type.position,
      categoryIds: links
        .filter((link) => link.product_type_id === type.id)
        .map((link) => link.category_id),
      fields: fields.filter((field) => field.product_type_id === type.id).map(toField),
    }));
  }

  /** The product's type, or null (also for a product that does not exist). */
  async typeOfProduct(productId: string, manager?: EntityManager): Promise<string | null> {
    const rows = (await this.manager(manager).query(
      `SELECT product_type_id FROM products WHERE id = $1`,
      [productId],
    )) as { product_type_id: string | null }[];
    return rows[0]?.product_type_id ?? null;
  }

  async setProductType(
    productId: string,
    productTypeId: string | null,
    manager?: EntityManager,
  ): Promise<void> {
    await this.manager(manager).query(`UPDATE products SET product_type_id = $2 WHERE id = $1`, [
      productId,
      productTypeId,
    ]);
  }

  /**
   * TASK-293 · the unit price inputs of these products, by id; a product that
   * states none (or does not exist) is absent.
   */
  async unitPricingFor(
    productIds: readonly string[],
    manager?: EntityManager,
  ): Promise<Map<string, ProductUnitPricing>> {
    if (productIds.length === 0) return new Map();
    const rows = (await this.manager(manager).query(
      `SELECT id, unit_measure_value, unit_measure_unit, unit_base_value, unit_base_unit
         FROM products
        WHERE id = ANY($1::uuid[]) AND unit_measure_value IS NOT NULL`,
      [[...productIds]],
    )) as UnitPricingRow[];
    const byId = new Map<string, ProductUnitPricing>();
    for (const row of rows) {
      const pricing = toUnitPricing(row);
      if (pricing !== null) byId.set(row.id, pricing);
    }
    return byId;
  }

  /** TASK-293 · set the four columns together, or clear them with null. */
  async setUnitPricing(
    productId: string,
    pricing: ProductUnitPricing | null,
    manager?: EntityManager,
  ): Promise<void> {
    await this.manager(manager).query(
      `UPDATE products
          SET unit_measure_value = $2::numeric, unit_measure_unit = $3,
              unit_base_value = $4::numeric, unit_base_unit = $5
        WHERE id = $1`,
      [
        productId,
        pricing === null ? null : String(pricing.measure.value),
        pricing?.measure.unit ?? null,
        pricing === null ? null : String(pricing.base.value),
        pricing?.base.unit ?? null,
      ],
    );
  }

  /**
   * TASK-296 · the service terms of these products, by id; a product with none
   * (or that does not exist) is absent.
   */
  async serviceTermsFor(
    productIds: readonly string[],
    manager?: EntityManager,
  ): Promise<Map<string, ProductServiceTerms>> {
    if (productIds.length === 0) return new Map();
    const rows = (await this.manager(manager).query(
      `SELECT id, duration_minutes, duration_max_minutes, price_type, price_max_minor
         FROM products
        WHERE id = ANY($1::uuid[]) AND duration_minutes IS NOT NULL`,
      [[...productIds]],
    )) as ServiceTermsRow[];
    const byId = new Map<string, ProductServiceTerms>();
    for (const row of rows) {
      const terms = toServiceTerms(row);
      if (terms !== null) byId.set(row.id, terms);
    }
    return byId;
  }

  /** TASK-296 · set the four columns together, or clear them with null. */
  async setServiceTerms(
    productId: string,
    terms: ProductServiceTerms | null,
    manager?: EntityManager,
  ): Promise<void> {
    await this.manager(manager).query(
      `UPDATE products
          SET duration_minutes = $2, duration_max_minutes = $3,
              price_type = $4, price_max_minor = $5::bigint
        WHERE id = $1`,
      [
        productId,
        terms?.durationMinutes ?? null,
        terms?.durationMaxMinutes ?? null,
        terms?.priceType ?? null,
        terms?.priceMaxMinor == null ? null : String(terms.priceMaxMinor),
      ],
    );
  }

  /** The product's answers, with each field's key. */
  async valuesFor(productId: string, manager?: EntityManager): Promise<StoredSpecValue[]> {
    const rows = (await this.manager(manager).query(
      `SELECT v.field_id, f.key, v.value_json
         FROM product_spec_values v
         JOIN product_spec_fields f ON f.id = v.field_id
        WHERE v.product_id = $1`,
      [productId],
    )) as { field_id: string; key: string; value_json: ProductSpecValue }[];
    return rows.map((row) => ({ fieldId: row.field_id, key: row.key, value: row.value_json }));
  }

  /** Replace the product's answers with this set, whole. */
  async replaceValues(
    productId: string,
    values: readonly { readonly fieldId: string; readonly value: ProductSpecValue }[],
    manager?: EntityManager,
  ): Promise<void> {
    const executor = this.manager(manager);
    await executor.query(`DELETE FROM product_spec_values WHERE product_id = $1`, [productId]);
    if (values.length === 0) return;
    await executor.query(
      `INSERT INTO product_spec_values (product_id, field_id, value_json)
       SELECT $1::uuid, v.field_id, v.value
         FROM jsonb_to_recordset($2::jsonb) AS v(field_id uuid, value jsonb)`,
      [
        productId,
        JSON.stringify(values.map((entry) => ({ field_id: entry.fieldId, value: entry.value }))),
      ],
    );
  }

  /** Drop the answers to fields that are not this type's (all of them for null). */
  async dropValuesOutside(
    productId: string,
    productTypeId: string | null,
    manager?: EntityManager,
  ): Promise<void> {
    await this.manager(manager).query(
      `DELETE FROM product_spec_values v
        WHERE v.product_id = $1
          AND NOT EXISTS (SELECT 1 FROM product_spec_fields f
                           WHERE f.id = v.field_id AND f.product_type_id = $2::uuid)`,
      [productId, productTypeId],
    );
  }
}

function toField(row: FieldRow): ProductSpecField {
  return {
    id: row.id,
    key: row.key,
    label: row.label,
    input: row.input,
    units: row.units,
    options: row.options,
    allowCustom: row.allow_custom,
    required: row.required,
    position: row.position,
  };
}
