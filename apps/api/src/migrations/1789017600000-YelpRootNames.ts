/**
 * The roots merged with Yelp's groups take Yelp's names — TASK-273b (`TAX-1`;
 * PRD §12 q1490, owner 2026-12-06: "rename them to Yelp's names").
 *
 * TASK-273 filed Yelp's groups under the roots JEIGER already had and kept
 * their names, so "Sports & Courts" held yoga and hiking and "Venues & Spaces"
 * held caterers and DJs. Five roots are Yelp groups and now say so, in both
 * trees:
 *
 * | slug                | before (product / business)              | Yelp                      |
 * | ------------------- | ---------------------------------------- | ------------------------- |
 * | `sports-recreation` | Sports & Courts / Sports & Recreation    | Active Life               |
 * | `events-venues`     | Venues & Spaces / Events & Venues        | Event Planning & Services |
 * | `arts-experiences`  | Arts & Experiences                       | Arts & Entertainment      |
 * | `food-drink`        | Food & Drink                             | Food                      |
 * | `hotels-lodging`    | Hotels & Travel / Hotels & Lodging       | Hotels & Travel           |
 *
 * Coffee & Tea and Flowers & Gifts already carry Yelp's names; Fashion &
 * Accessories is no Yelp group (Yelp's Fashion is a kind of Shopping), so it
 * keeps its name. Slugs never change: every link and filter keeps working.
 *
 * **Only a name a migration or the launch catalogue gave is replaced**
 * (`FROM_NAMES`), so a root an administrator renamed on purpose is left alone.
 * `down()` puts back the name each tree had, on rows still carrying Yelp's.
 * Backward-compatible: names are data every release reads.
 */

import type { MigrationInterface, QueryRunner } from 'typeorm';

interface Rename {
  readonly slug: string;
  readonly to: string;
  /** Names a migration or the launch catalogue gave this root, in either tree. */
  readonly from: readonly string[];
  /** What `down()` restores, per tree. */
  readonly was: { readonly product: string; readonly business: string };
}

export const YELP_ROOT_RENAMES: readonly Rename[] = [
  {
    slug: 'sports-recreation',
    to: 'Active Life',
    from: ['Sports & Courts', 'Sports & Recreation'],
    was: { product: 'Sports & Courts', business: 'Sports & Recreation' },
  },
  {
    slug: 'events-venues',
    to: 'Event Planning & Services',
    from: ['Venues & Spaces', 'Events & Venues'],
    was: { product: 'Venues & Spaces', business: 'Events & Venues' },
  },
  {
    slug: 'arts-experiences',
    to: 'Arts & Entertainment',
    from: ['Arts & Experiences'],
    was: { product: 'Arts & Experiences', business: 'Arts & Experiences' },
  },
  {
    slug: 'food-drink',
    to: 'Food',
    from: ['Food & Drink'],
    was: { product: 'Food & Drink', business: 'Food & Drink' },
  },
  {
    slug: 'hotels-lodging',
    to: 'Hotels & Travel',
    from: ['Hotels & Travel', 'Hotels & Lodging'],
    was: { product: 'Hotels & Travel', business: 'Hotels & Lodging' },
  },
];

export class YelpRootNames1789017600000 implements MigrationInterface {
  name = 'YelpRootNames1789017600000';

  async up(queryRunner: QueryRunner): Promise<void> {
    for (const rename of YELP_ROOT_RENAMES) {
      // oxlint-disable-next-line no-await-in-loop -- five statements, one runner.
      await queryRunner.query(
        `UPDATE categories SET name = $1, updated_at = now()
          WHERE parent_id IS NULL AND slug = $2 AND kind IN ('product', 'business')
            AND name = ANY($3::text[])`,
        [rename.to, rename.slug, [...rename.from]],
      );
    }
  }

  async down(queryRunner: QueryRunner): Promise<void> {
    for (const rename of YELP_ROOT_RENAMES) {
      for (const kind of ['product', 'business'] as const) {
        // oxlint-disable-next-line no-await-in-loop -- ten statements, one runner.
        await queryRunner.query(
          `UPDATE categories SET name = $1, updated_at = now()
            WHERE parent_id IS NULL AND slug = $2 AND kind = $3 AND name = $4`,
          [rename.was[kind], rename.slug, kind, rename.to],
        );
      }
    }
  }
}
