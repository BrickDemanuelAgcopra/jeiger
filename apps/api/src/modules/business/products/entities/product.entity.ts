/**
 * `products` — PDD §5.2, `BIZ-3`.
 *
 * PDD §5.2 writes the row as
 * `products(id, business_id, name, description, price, currency, category_id,
 * tags[], images[], stock_status, featured, status)`. Every column of that is
 * here; three additions are deliberate.
 *
 * 1. **`price` is `priceMinor`, a `bigint`.** Named for what it holds so no
 *    caller can read it as a decimal, and typed `string | null` because
 *    `node-postgres` returns `bigint` as a string — a JavaScript `number`
 *    cannot hold every `int8`, and silently narrowing money to a float is the
 *    thing CLAUDE.md prohibits outright. `ProductStore` converts at the edge.
 *
 * 2. **`slug`.** Unique *within the business*, not platform-wide: two shops may
 *    both sell a "house-blend", and the product URL is nested under the
 *    listing's.
 *
 * 3. **`url` and `moderationNote`.** `HOME-2`'s Visit Site target, moderated on
 *    write against `product.url_policy`; and the reason an administrator gave
 *    when they rejected the product, which the dashboard shows its owner.
 *
 * `images` holds media ids in card order. The *ownership* of those media rows
 * is `(owner_type, owner_id) = ('product', products.id)` in the `media` table —
 * this column is the selection and the ordering, and `ProductService` proves
 * every id in it belongs to this product before writing.
 */

import {
  Column,
  CreateDateColumn,
  Entity,
  Index,
  PrimaryGeneratedColumn,
  UpdateDateColumn,
} from 'typeorm';
import type { CurrencyCode, ProductStatus, StockStatus } from '@jeiger/contracts';

@Entity({ name: 'products' })
/** The dashboard read, and the per-business ceiling check. */
@Index('products_business_status_idx', ['businessId', 'status'])
/** The §40 Products queue: one status, oldest first. */
@Index('products_status_created_idx', ['status', 'createdAt'])
export class ProductRow {
  @PrimaryGeneratedColumn('uuid')
  id!: string;

  @Column({ name: 'business_id', type: 'uuid' })
  businessId!: string;

  /** Unique within the business — see the header. */
  @Column({ type: 'text' })
  slug!: string;

  @Column({ type: 'text' })
  name!: string;

  @Column({ type: 'text', nullable: true })
  description!: string | null;

  /**
   * Integer minor units, as a string.
   *
   * `bigint` over the wire is a string in `node-postgres`, and that is left
   * alone here rather than parsed by a transformer: a transformer that returned
   * `number` would be a silent precision loss on exactly the currencies
   * (JPY, KRW) the `bigint` was chosen for. `ProductStore` is the one place it
   * becomes a number, and it checks the range there.
   */
  @Column({ name: 'price_minor', type: 'bigint', nullable: true })
  priceMinor!: string | null;

  @Column({ type: 'text' })
  currency!: CurrencyCode;

  /**
   * The `TAX-1` category this product files under.
   *
   * `ON DELETE SET NULL` in the migration, not `CASCADE`: merging a category
   * away must not delete the products in it.
   */
  @Column({ name: 'category_id', type: 'uuid', nullable: true })
  categoryId!: string | null;

  /** Free text the Theme search matches on. Not taxonomy — see `TAX-2` for that. */
  @Column({ type: 'text', array: true, default: () => `'{}'::text[]` })
  tags!: string[];

  /** Media ids in card order; the first is the masonry image. */
  @Column({ type: 'uuid', array: true, default: () => `'{}'::uuid[]` })
  images!: string[];

  @Column({ name: 'stock_status', type: 'text', default: 'in_stock' })
  stockStatus!: StockStatus;

  /** `HOME-2`'s Visit Site target. Null falls back to the listing's website. */
  @Column({ type: 'text', nullable: true })
  url!: string | null;

  /**
   * Paid placement in the masonry (`masonry.featured.buy`).
   *
   * Set only through its own route, and only while the business is under the
   * limit its plan resolves. The database also refuses it on a product that is
   * not `active`, so paid placement can never point at a 404.
   */
  @Column({ type: 'boolean', default: false })
  featured!: boolean;

  @Column({ type: 'text', default: 'draft' })
  status!: ProductStatus;

  /** Why an administrator rejected it. Shown to the owner in the dashboard. */
  @Column({ name: 'moderation_note', type: 'text', nullable: true })
  moderationNote!: string | null;

  @CreateDateColumn({ name: 'created_at', type: 'timestamptz' })
  createdAt!: Date;

  @UpdateDateColumn({ name: 'updated_at', type: 'timestamptz' })
  updatedAt!: Date;
}
