/**
 * `business_categories` — which of `TAX-1`'s categories a listing is filed
 * under (`BIZ-1`, PDD §5.2's `category_id`, widened).
 *
 * PDD §5.2 abbreviates this to one `category_id` on `businesses`, and
 * `catalog.max_categories_per_business` — a key that predates this task —
 * already says a listing has several. So it is a join table, with **exactly one
 * primary** enforced by a partial unique index on `(business_id) WHERE
 * is_primary`. That index is the whole reason the flag is safe to rely on:
 * "which category is this business really" is answered by the database rather
 * than by whichever service last wrote a row.
 *
 * The rows are what `BusinessCategoryContextGuard` reads to fill
 * `request.categoryIds`, and therefore what PDD §6 step 3 gates on — so the
 * uniqueness is not cosmetic. Any one qualifying category is enough for
 * eligibility (`CategoryEligibilityService.decide`), which is the reading of
 * step 5 the taxonomy module already took: a listing filed under *Restaurants*
 * and *Bars* is venue-capable if either is.
 */

import { Column, CreateDateColumn, Entity, Index, PrimaryColumn } from 'typeorm';

@Entity({ name: 'business_categories' })
/** The taxonomy console read: everything filed under one category. */
@Index('business_categories_category_idx', ['categoryId'])
export class BusinessCategoryRow {
  @PrimaryColumn({ name: 'business_id', type: 'uuid' })
  businessId!: string;

  @PrimaryColumn({ name: 'category_id', type: 'uuid' })
  categoryId!: string;

  @Column({ name: 'is_primary', type: 'boolean', default: false })
  isPrimary!: boolean;

  @CreateDateColumn({ name: 'created_at', type: 'timestamptz' })
  createdAt!: Date;
}
