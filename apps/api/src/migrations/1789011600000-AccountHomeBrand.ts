/**
 * An account's home white-label brand — P107 · TASK-107b (`MON-4`; feature map
 * §39; ADR-170 §1).
 *
 * **`users.home_brand_id`** — the brand an account signed up on; `NULL` is the
 * core. Fixed at sign-up: `users_home_brand_frozen` refuses any change, because
 * every session's binding and every payment's brand is read from it, and an
 * account that could move brands could move its prices.
 *
 * **No foreign key onto `brands`**, for `transactions.partner_id`'s reason and
 * one of its own: `users` is identity's table, and a brand row is never deleted
 * (a retired brand keeps its id and slug), so the reference cannot dangle. It
 * also leaves `WhiteLabelBrands` free to go down and up per test.
 *
 * Its own migration, apart from `TransactionBrand`, because the suites that
 * hand-list identity's migrations have no `transactions` table.
 *
 * Backward-compatible with the release before it: a nullable column and a
 * trigger on a column nothing wrote before this release.
 */

import type { MigrationInterface, QueryRunner } from 'typeorm';

export class AccountHomeBrand1789011600000 implements MigrationInterface {
  name = 'AccountHomeBrand1789011600000';

  async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`ALTER TABLE users ADD COLUMN home_brand_id uuid`);
    await queryRunner.query(`
      COMMENT ON COLUMN users.home_brand_id IS
        'TASK-107b: the white-label brand the account signed up on; NULL = the core. Fixed at sign-up (ADR-170).'
    `);
    await queryRunner.query(`
      CREATE FUNCTION users_home_brand_frozen() RETURNS trigger LANGUAGE plpgsql AS $$
      BEGIN
        IF NEW.home_brand_id IS DISTINCT FROM OLD.home_brand_id THEN
          RAISE EXCEPTION 'users.home_brand_id is fixed at sign-up and never changes'
            USING ERRCODE = '0A000';
        END IF;
        RETURN NEW;
      END
      $$
    `);
    await queryRunner.query(`
      CREATE TRIGGER users_home_brand_frozen BEFORE UPDATE OF home_brand_id ON users
      FOR EACH ROW EXECUTE FUNCTION users_home_brand_frozen()
    `);
  }

  async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`DROP TRIGGER IF EXISTS users_home_brand_frozen ON users`);
    await queryRunner.query(`DROP FUNCTION IF EXISTS users_home_brand_frozen()`);
    await queryRunner.query(`ALTER TABLE users DROP COLUMN IF EXISTS home_brand_id`);
  }
}
