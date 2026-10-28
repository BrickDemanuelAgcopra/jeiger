/**
 * Eleven business categories the owner asked for — TASK-195b (`TAX-1`,
 * `BIZ-2`; PRD §12 q1308, owner 2026-10-26).
 *
 * Hotels, Conference Facilities, Event Venue, Banquet Hall, Party Planner,
 * Sports Club, Tennis Court, Recreation Center, Pickleball courts, Beach Resort
 * and Basketball Court — "lumped into subcategories … the important thing is
 * that they are displayed". So three new roots, each with its kinds beneath,
 * in the two-level shape the launch catalogue already uses (`Food & Drink` →
 * `Bakeries`): a business files itself under the kind, and a consumer filter
 * on the root finds every kind under it.
 *
 * **Data, not schema.** Rows in `categories`, which every release already
 * reads, so the release before this one serves them unchanged after a `helm
 * rollback` (CLAUDE.md: backward-compatible with the release before). No
 * category list is cached (`taxonomy.constants.ts` caches eligibility and
 * ancestor paths only), so they appear on the next read.
 *
 * **Idempotent.** `ON CONFLICT DO NOTHING` against `categories_parent_slug_key`
 * `(kind, parent_id, slug) NULLS NOT DISTINCT`: a root an administrator already
 * made with one of these slugs is reused rather than duplicated, and its
 * children land under it.
 *
 * **`down()` refuses while any of them is in use** — a business filed under
 * one, a product, or a submission waiting for review that names one. Deleting
 * a merchant's categorisation is not a migration's decision (the
 * `TelnyxProvider` rule); with none in use, it removes exactly these rows.
 */

import type { MigrationInterface, QueryRunner } from 'typeorm';

/** Root slug → its name and its kinds. Positions follow this order. */
export const VENUE_LODGING_SPORTS_CATEGORIES = [
  {
    slug: 'hotels-lodging',
    name: 'Hotels & Lodging',
    children: [
      { slug: 'hotels', name: 'Hotels' },
      { slug: 'beach-resorts', name: 'Beach Resorts' },
    ],
  },
  {
    slug: 'events-venues',
    name: 'Events & Venues',
    children: [
      { slug: 'event-venues', name: 'Event Venues' },
      { slug: 'conference-facilities', name: 'Conference Facilities' },
      { slug: 'banquet-halls', name: 'Banquet Halls' },
      { slug: 'party-planners', name: 'Party Planners' },
    ],
  },
  {
    slug: 'sports-recreation',
    name: 'Sports & Recreation',
    children: [
      { slug: 'sports-clubs', name: 'Sports Clubs' },
      { slug: 'recreation-centers', name: 'Recreation Centers' },
      { slug: 'tennis-courts', name: 'Tennis Courts' },
      { slug: 'pickleball-courts', name: 'Pickleball Courts' },
      { slug: 'basketball-courts', name: 'Basketball Courts' },
    ],
  },
] as const;

export class VenueLodgingSportsCategories1789012790000 implements MigrationInterface {
  name = 'VenueLodgingSportsCategories1789012790000';

  async up(queryRunner: QueryRunner): Promise<void> {
    for (const [rootIndex, root] of VENUE_LODGING_SPORTS_CATEGORIES.entries()) {
      // oxlint-disable-next-line no-await-in-loop -- each root before its children, one runner.
      await queryRunner.query(
        `INSERT INTO categories (kind, parent_id, name, slug, status, position)
         VALUES ('business', NULL, $1, $2, 'active', $3)
         ON CONFLICT DO NOTHING`,
        [root.name, root.slug, rootIndex],
      );

      for (const [childIndex, child] of root.children.entries()) {
        // oxlint-disable-next-line no-await-in-loop -- as above.
        await queryRunner.query(
          `INSERT INTO categories (kind, parent_id, name, slug, status, position)
           SELECT 'business', parent.id, $1, $2, 'active', $3
             FROM categories parent
            WHERE parent.kind = 'business' AND parent.parent_id IS NULL AND parent.slug = $4
           ON CONFLICT DO NOTHING`,
          [child.name, child.slug, childIndex, root.slug],
        );
      }
    }
  }

  async down(queryRunner: QueryRunner): Promise<void> {
    const ids = await this.ids(queryRunner);
    if (ids.length === 0) return;

    const [usage] = (await queryRunner.query(
      `SELECT
         (SELECT count(*) FROM business_categories WHERE category_id = ANY($1::uuid[]))::int AS businesses,
         (SELECT count(*) FROM products WHERE category_id = ANY($1::uuid[]))::int AS products,
         (SELECT count(*) FROM business_submissions
           WHERE payload_json -> 'categoryIds' ?| $1::text[])::int AS submissions`,
      [ids],
    )) as [{ businesses: number; products: number; submissions: number }];

    if (usage.businesses + usage.products + usage.submissions > 0) {
      throw new Error(
        'VenueLodgingSportsCategories: refusing to delete categories in use ' +
          `(${usage.businesses} business assignment(s), ${usage.products} product(s), ` +
          `${usage.submissions} submission(s)). Reassign them first.`,
      );
    }

    // Children first: `categories_parent_fkey` is `ON DELETE RESTRICT`.
    await queryRunner.query(
      `DELETE FROM categories WHERE id = ANY($1::uuid[]) AND parent_id IS NOT NULL`,
      [ids],
    );
    await queryRunner.query(
      `DELETE FROM categories c
        WHERE c.id = ANY($1::uuid[])
          AND NOT EXISTS (SELECT 1 FROM categories child WHERE child.parent_id = c.id)`,
      [ids],
    );
  }

  /** The ids of exactly the rows `up()` names, under the roots it names. */
  private async ids(queryRunner: QueryRunner): Promise<string[]> {
    const roots = VENUE_LODGING_SPORTS_CATEGORIES.map((root) => root.slug);
    const children = VENUE_LODGING_SPORTS_CATEGORIES.flatMap((root) =>
      root.children.map((child) => `${root.slug}/${child.slug}`),
    );
    const rows = (await queryRunner.query(
      `SELECT c.id
         FROM categories c
         LEFT JOIN categories parent ON parent.id = c.parent_id
        WHERE c.kind = 'business'
          AND ((c.parent_id IS NULL AND c.slug = ANY($1::text[]))
            OR (parent.parent_id IS NULL AND parent.slug || '/' || c.slug = ANY($2::text[])))`,
      [roots, children],
    )) as { id: string }[];
    return rows.map((row) => row.id);
  }
}
