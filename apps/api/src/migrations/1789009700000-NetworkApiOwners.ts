/**
 * A Pro Network may own API applications (P100h · `NET-1`, `MON-3`; PRD §12
 * q922; ADR-138).
 *
 * The four owner-keyed tables of the public API — `api_applications`,
 * `api_billing_accounts`, `api_invoices`, `api_abuse_detections` — keep their
 * `business_id` and gain a `network_id`, and each row names **exactly one**
 * (`num_nonnulls(...) = 1`, one CHECK per table). No `owner_type` column: it
 * would be a third fact to keep in step with the two ids.
 *
 * `api_billing_accounts` was keyed by `business_id`, which may now be null, so
 * it gains a surrogate `id` primary key and one unique constraint per owner —
 * a plain `UNIQUE`, so the release before this one's
 * `ON CONFLICT (business_id)` still finds its arbiter.
 *
 * `network_id` carries no foreign key, for `business_id`'s reason: the owner's
 * table is another module's (CLAUDE.md, modules never read each other's
 * tables). Backward-compatible with the release before it: every row it writes
 * names a business, which every new CHECK accepts.
 */

import type { MigrationInterface, QueryRunner } from 'typeorm';

/** The tables whose owner was a business only, each with its owner CHECK's name. */
const OWNED = [
  ['api_applications', 'api_applications_owner_check'],
  ['api_invoices', 'api_invoices_owner_check'],
  ['api_abuse_detections', 'api_abuse_detections_owner_check'],
] as const;

export class NetworkApiOwners1789009700000 implements MigrationInterface {
  name = 'NetworkApiOwners1789009700000';

  async up(queryRunner: QueryRunner): Promise<void> {
    for (const [table, check] of OWNED) {
      // oxlint-disable-next-line no-await-in-loop -- DDL, one table at a time.
      await queryRunner.query(`
        ALTER TABLE ${table}
          ALTER COLUMN business_id DROP NOT NULL,
          ADD COLUMN network_id uuid NULL,
          ADD CONSTRAINT ${check} CHECK (num_nonnulls(business_id, network_id) = 1)
      `);
    }
    await queryRunner.query(`
      CREATE INDEX api_applications_network_idx ON api_applications (network_id, created_at)
        WHERE network_id IS NOT NULL
    `);
    await queryRunner.query(`
      CREATE INDEX api_invoices_network_idx ON api_invoices (network_id, month DESC)
        WHERE network_id IS NOT NULL
    `);

    await queryRunner.query(`
      ALTER TABLE api_billing_accounts
        DROP CONSTRAINT api_billing_accounts_pkey,
        ALTER COLUMN business_id DROP NOT NULL,
        ADD COLUMN id uuid NOT NULL DEFAULT gen_random_uuid(),
        ADD COLUMN network_id uuid NULL,
        ADD CONSTRAINT api_billing_accounts_pkey PRIMARY KEY (id),
        ADD CONSTRAINT api_billing_accounts_business_unique UNIQUE (business_id),
        ADD CONSTRAINT api_billing_accounts_network_unique UNIQUE (network_id),
        ADD CONSTRAINT api_billing_accounts_owner_check
          CHECK (num_nonnulls(business_id, network_id) = 1)
    `);
  }

  async down(queryRunner: QueryRunner): Promise<void> {
    // A network's rows cannot be expressed without the column. Invoices first:
    // their foreign key to `api_usage_monthly` restricts the application's
    // cascade. The money itself stays in `transactions`, which is commerce's.
    await queryRunner.query(`DELETE FROM api_invoices WHERE network_id IS NOT NULL`);
    await queryRunner.query(`DELETE FROM api_applications WHERE network_id IS NOT NULL`);
    await queryRunner.query(`DELETE FROM api_billing_accounts WHERE network_id IS NOT NULL`);

    await queryRunner.query(`
      ALTER TABLE api_billing_accounts
        DROP CONSTRAINT api_billing_accounts_owner_check,
        DROP CONSTRAINT api_billing_accounts_network_unique,
        DROP CONSTRAINT api_billing_accounts_business_unique,
        DROP CONSTRAINT api_billing_accounts_pkey,
        DROP COLUMN network_id,
        DROP COLUMN id,
        ALTER COLUMN business_id SET NOT NULL,
        ADD CONSTRAINT api_billing_accounts_pkey PRIMARY KEY (business_id)
    `);
    await queryRunner.query(`DROP INDEX IF EXISTS api_invoices_network_idx`);
    await queryRunner.query(`DROP INDEX IF EXISTS api_applications_network_idx`);
    for (const [table, check] of OWNED.toReversed()) {
      // oxlint-disable-next-line no-await-in-loop -- DDL, one table at a time.
      await queryRunner.query(`
        ALTER TABLE ${table}
          DROP CONSTRAINT ${check},
          DROP COLUMN network_id,
          ALTER COLUMN business_id SET NOT NULL
      `);
    }
  }
}
