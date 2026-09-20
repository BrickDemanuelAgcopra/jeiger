import type { MigrationInterface, QueryRunner } from 'typeorm';

/**
 * A tombstone has no body — but a post with no body is not a tombstone
 * (P82b · `PAGE-1`).
 *
 * `business_posts_tombstone_check` shipped as an **equivalence**:
 *
 * ```sql
 * (status = 'removed') = (body IS NULL AND cardinality(media_ids) = 0)
 * ```
 *
 * The forward half is the rule PDD §5.2 states: removing a post keeps the row
 * and clears its body and its photos, so a Trust & Safety case that named it
 * still points at something. The reverse half is not a rule at all, and it
 * refused an ordinary post: `body` is optional on `PostWriteDto` and §25 row 2
 * sells "updates" — **"Closed Monday" with no paragraph and no photo** is the
 * shortest useful thing a business can write, and the database called it a
 * tombstone and refused to insert it.
 *
 * So the constraint becomes an implication, which is what "a tombstone has no
 * body" says: nothing is claimed about a post that is not one.
 *
 * ## Why no test caught it
 *
 * Every fixture wrote a body. The integration suite, the unit suites and
 * P82a's own sixteen cases all did, so the only way in was the first title in
 * a real form — which is the P81b rule ("run the flow in a browser") earning
 * its place a second time. The regression is now the *first* post
 * `business-page.integration.test.ts` writes.
 *
 * ## Why a migration rather than an edit to the original
 *
 * P75's rule: a CHECK is only created once, so editing the `CREATE TABLE` it
 * lives in changes nothing on any database that has already run it — and every
 * test database is fresh, which is exactly why staging and a local stack are
 * the only places this class of mistake ever shows up.
 */
export class BusinessPostTombstoneCheck1789006350000 implements MigrationInterface {
  name = 'BusinessPostTombstoneCheck1789006350000';

  public async up(runner: QueryRunner): Promise<void> {
    await runner.query(
      `ALTER TABLE business_posts DROP CONSTRAINT IF EXISTS business_posts_tombstone_check`,
    );
    await runner.query(
      `ALTER TABLE business_posts ADD CONSTRAINT business_posts_tombstone_check CHECK (
         status <> 'removed' OR (body IS NULL AND cardinality(media_ids) = 0)
       )`,
    );
  }

  public async down(runner: QueryRunner): Promise<void> {
    await runner.query(
      `ALTER TABLE business_posts DROP CONSTRAINT IF EXISTS business_posts_tombstone_check`,
    );
    await runner.query(
      `ALTER TABLE business_posts ADD CONSTRAINT business_posts_tombstone_check CHECK (
         (status = 'removed') = (body IS NULL AND cardinality(media_ids) = 0)
       )`,
    );
  }
}
