/**
 * Every statement on `products.variant_axes` and `product_variants` (TASK-294 ·
 * `BIZ-12` C, PDD §8.15 C).
 *
 * Explicit SQL rather than entities, for the reason `ProductTypeStore` gives:
 * `ProductRow` maps none of these, so every suite that hand-lists the product
 * migrations keeps loading `ProductRow` against a table without them. Every
 * value is a bind parameter, and every method takes an `EntityManager` so a
 * write joins the product's transaction.
 */

import { Injectable } from '@nestjs/common';
import { InjectDataSource } from '@nestjs/typeorm';
import { DataSource, type EntityManager } from 'typeorm';
import type {
  ProductVariant,
  ProductVariantAxes,
  ProductVariantStatus,
  StockStatus,
} from '@jeiger/contracts';

import { toMinor } from './product.store.js';

interface VariantRow {
  id: string;
  product_id: string;
  options: string[];
  sku: string | null;
  price_minor: string | null;
  stock_status: StockStatus;
  image_id: string | null;
  position: number;
  status: ProductVariantStatus;
}

/** A stored combination, archived ones included. */
export interface StoredVariant extends ProductVariant {
  readonly productId: string;
  readonly position: number;
  readonly status: ProductVariantStatus;
}

/** What a write stores for one combination. */
export interface VariantValues {
  readonly options: readonly string[];
  readonly sku: string | null;
  readonly priceMinor: number | null;
  readonly stockStatus: StockStatus;
  readonly imageId: string | null;
  readonly position: number;
}

function toVariant(row: VariantRow): StoredVariant {
  return {
    id: row.id,
    productId: row.product_id,
    options: row.options,
    sku: row.sku,
    priceMinor: toMinor(row.price_minor),
    stockStatus: row.stock_status,
    imageId: row.image_id,
    position: row.position,
    status: row.status,
  };
}

const VARIANT_COLUMNS = `id, product_id, options, sku, price_minor, stock_status, image_id, position, status`;

@Injectable()
export class ProductVariantStore {
  constructor(@InjectDataSource() private readonly dataSource: DataSource) {}

  private manager(manager?: EntityManager): EntityManager {
    return manager ?? this.dataSource.manager;
  }

  async axesOf(productId: string, manager?: EntityManager): Promise<ProductVariantAxes> {
    const rows = (await this.manager(manager).query(
      `SELECT variant_axes FROM products WHERE id = $1`,
      [productId],
    )) as { variant_axes: ProductVariantAxes }[];
    return rows[0]?.variant_axes ?? [];
  }

  async setAxes(
    productId: string,
    axes: ProductVariantAxes,
    manager?: EntityManager,
  ): Promise<void> {
    await this.manager(manager).query(
      `UPDATE products SET variant_axes = $2::jsonb WHERE id = $1`,
      [productId, JSON.stringify(axes)],
    );
  }

  /** A product's combinations in picker order; `activeOnly` leaves the archived out. */
  async variantsOf(
    productId: string,
    options: { readonly activeOnly?: boolean } = {},
    manager?: EntityManager,
  ): Promise<StoredVariant[]> {
    const rows = (await this.manager(manager).query(
      `SELECT ${VARIANT_COLUMNS} FROM product_variants
        WHERE product_id = $1 ${options.activeOnly === true ? `AND status = 'active'` : ''}
        ORDER BY position, created_at`,
      [productId],
    )) as VariantRow[];
    return rows.map(toVariant);
  }

  /** One combination of one product, archived or not; undefined when it is not that product's. */
  async findVariant(
    productId: string,
    variantId: string,
    manager?: EntityManager,
  ): Promise<StoredVariant | undefined> {
    const rows = (await this.manager(manager).query(
      `SELECT ${VARIANT_COLUMNS} FROM product_variants WHERE id = $1 AND product_id = $2`,
      [variantId, productId],
    )) as VariantRow[];
    const row = rows[0];
    return row === undefined ? undefined : toVariant(row);
  }

  /** Which of these products are sold in variants (a page of cards). */
  async withVariants(productIds: readonly string[], manager?: EntityManager): Promise<Set<string>> {
    if (productIds.length === 0) return new Set();
    const rows = (await this.manager(manager).query(
      `SELECT DISTINCT product_id FROM product_variants
        WHERE product_id = ANY($1::uuid[]) AND status = 'active'`,
      [productIds],
    )) as { product_id: string }[];
    return new Set(rows.map((row) => row.product_id));
  }

  async insert(productId: string, values: VariantValues, manager?: EntityManager): Promise<void> {
    await this.manager(manager).query(
      `INSERT INTO product_variants
              (product_id, options, sku, price_minor, stock_status, image_id, position, status)
       VALUES ($1, $2::text[], $3, $4, $5, $6, $7, 'active')`,
      [
        productId,
        values.options,
        values.sku,
        values.priceMinor === null ? null : String(values.priceMinor),
        values.stockStatus,
        values.imageId,
        values.position,
      ],
    );
  }

  /** Rewrite a kept combination, bringing an archived one back. */
  async update(id: string, values: VariantValues, manager?: EntityManager): Promise<void> {
    await this.manager(manager).query(
      `UPDATE product_variants
          SET sku = $2, price_minor = $3, stock_status = $4, image_id = $5, position = $6,
              status = 'active', updated_at = now()
        WHERE id = $1`,
      [
        id,
        values.sku,
        values.priceMinor === null ? null : String(values.priceMinor),
        values.stockStatus,
        values.imageId,
        values.position,
      ],
    );
  }

  async archive(ids: readonly string[], manager?: EntityManager): Promise<void> {
    if (ids.length === 0) return;
    await this.manager(manager).query(
      `UPDATE product_variants SET status = 'archived', updated_at = now()
        WHERE id = ANY($1::uuid[]) AND status = 'active'`,
      [ids],
    );
  }
}
