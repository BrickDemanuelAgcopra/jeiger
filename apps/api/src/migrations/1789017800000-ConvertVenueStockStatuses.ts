/**
 * Every venue, space and court already listed says Open rather than In stock —
 * TASK-275b (`BIZ-3`, PRD §12 q1491; owner 2026-12-06: "yes, convert them in
 * the next release").
 *
 * TASK-275 added the booking statuses and left existing rows alone, because
 * the release before it could not read them. That release (v0.7.109) can, so
 * this one rewrites them: a product filed anywhere beneath a booking root
 * (`BOOKING_CATEGORY_ROOTS`, the root found by walking `parent_id`) that still
 * carries a goods status takes the same meaning in the booking words
 * (`stockStatusInVocabulary`):
 *
 * | goods | booking |
 * |---|---|
 * | in_stock | open |
 * | out_of_stock | fully_booked |
 * | preorder | opening_soon |
 * | discontinued | permanently_closed |
 *
 * The mapping is generated from the contracts function, never written by hand.
 * A status a business already set in the booking words is untouched.
 *
 * **Backward-compatible with the release before**, which reads every booking
 * status. `down` maps every booking status back to its goods meaning, so
 * TASK-275's own `down` can then run; a business's own choice of
 * "Limited availability" or "Temporarily closed" comes back as In stock / Out
 * of stock, the meaning the release before has.
 *
 * The search index keeps the old value until the product is next indexed; no
 * surface draws a search card's stock status.
 */

import type { MigrationInterface, QueryRunner } from 'typeorm';
import {
  BOOKING_CATEGORY_ROOTS,
  BOOKING_STOCK_STATUSES,
  GOODS_STOCK_STATUSES,
  stockStatusInVocabulary,
  type StockStatus,
} from '@jeiger/contracts';

// Nothing but the class is exported: TypeORM loads every exported function of
// a migration file as a migration.

/** `[from, to]` pairs into one vocabulary, from the contracts rule. */
function pairs(from: readonly StockStatus[], to: 'goods' | 'booking'): [string[], string[]] {
  return [[...from], from.map((status) => stockStatusInVocabulary(status, to))];
}

export class ConvertVenueStockStatuses1789017800000 implements MigrationInterface {
  name = 'ConvertVenueStockStatuses1789017800000';

  async up(queryRunner: QueryRunner): Promise<void> {
    const [from, to] = pairs(GOODS_STOCK_STATUSES, 'booking');
    await queryRunner.query(
      `WITH RECURSIVE chain AS (
         SELECT id, id AS root_id, parent_id, 0 AS depth FROM categories WHERE kind = 'product'
         UNION ALL
         -- Bounded: a cycle in hand-edited data cannot run the walk forever.
         SELECT chain.id, parent.id, parent.parent_id, chain.depth + 1
           FROM chain JOIN categories parent ON parent.id = chain.parent_id
          WHERE chain.depth < 16
       ),
       booking AS (
         SELECT chain.id FROM chain
           JOIN categories root ON root.id = chain.root_id
          WHERE chain.parent_id IS NULL AND root.slug = ANY($1::text[])
       ),
       mapping AS (
         SELECT * FROM unnest($2::text[], $3::text[]) AS m(goods, booked)
       )
       UPDATE products p
          SET stock_status = mapping.booked, updated_at = now()
         FROM mapping
        WHERE p.stock_status = mapping.goods
          AND p.category_id IN (SELECT id FROM booking)`,
      [[...BOOKING_CATEGORY_ROOTS], from, to],
    );
  }

  async down(queryRunner: QueryRunner): Promise<void> {
    const [from, to] = pairs(BOOKING_STOCK_STATUSES, 'goods');
    await queryRunner.query(
      `UPDATE products p
          SET stock_status = m.goods, updated_at = now()
         FROM unnest($1::text[], $2::text[]) AS m(booked, goods)
        WHERE p.stock_status = m.booked`,
      [from, to],
    );
  }
}
