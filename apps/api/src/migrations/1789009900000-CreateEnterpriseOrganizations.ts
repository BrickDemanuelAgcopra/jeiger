/**
 * P101a · `ADS-3` — enterprise organizations (feature map §27 row 1; ADR-141).
 *
 * - `business_organizations` — a brand account over several listings: its name,
 *   who founded it, and an administrator's suspension (§27 Super Admin:
 *   "Parent-child hierarchy"). Created `active` (q955).
 * - `organization_locations` — a listing's standing with an organization, one
 *   row per membership with its history. A partial unique index holds the rule
 *   a service could only race: a listing is **active in one organization at a
 *   time** (q957). `store_code` is the location's own code ("store number"),
 *   unique per organization among active rows — the key a bulk update finds a
 *   location by.
 * - `organization_location_groups` and `…_members` — §27's "location grouping".
 *   A membership row is the group's claim; whether the listing is still an
 *   active location is the locations table's answer, asked at read time, so
 *   removing a location needs no second write to stay correct.
 * - `organization_imports` — one bulk-update file: its dry run (`rows_json`,
 *   `problems_json`) and, once applied, what happened to each row.
 *
 * No foreign key from `business_id` to `businesses`: the tables belong to one
 * module (`business`), a listing is never hard-deleted while something names it
 * (it goes `removed`), and erasure nulls people rather than rows (the
 * `network_groups` arrangement). The organization ids do reference the
 * organizations table, which nothing deletes.
 *
 * Grants at an organization or a location group are `user_roles` rows whose
 * `scope_id` names it; that column has no foreign key on purpose (P13), so no
 * change there.
 */

import {
  ORGANIZATION_IMPORT_STATUSES,
  ORGANIZATION_LOCATION_STATUSES,
  ORGANIZATION_STATUSES,
} from '@jeiger/contracts';
import type { MigrationInterface, QueryRunner } from 'typeorm';

/** `'a', 'b'` — written from the catalogue, never by hand. */
const list = (values: readonly string[]): string => values.map((value) => `'${value}'`).join(', ');

export class CreateEnterpriseOrganizations1789009900000 implements MigrationInterface {
  name = 'CreateEnterpriseOrganizations1789009900000';

  async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`
      CREATE TABLE business_organizations (
        id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
        name text NOT NULL,
        description text,
        status text NOT NULL DEFAULT 'active',
        owner_user_id uuid,
        created_by uuid,
        decided_by uuid,
        decided_at timestamptz,
        decision_note text,
        created_at timestamptz NOT NULL DEFAULT now(),
        updated_at timestamptz NOT NULL DEFAULT now(),
        CONSTRAINT business_organizations_status_check
          CHECK (status IN (${list(ORGANIZATION_STATUSES)})),
        -- A suspension says when it was decided.
        CONSTRAINT business_organizations_decided_check
          CHECK ((status = 'suspended') <= (decided_at IS NOT NULL))
      )
    `);
    await queryRunner.query(
      `CREATE INDEX business_organizations_status_created_idx
         ON business_organizations (status, created_at, id)`,
    );

    await queryRunner.query(`
      CREATE TABLE organization_locations (
        id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
        organization_id uuid NOT NULL REFERENCES business_organizations (id),
        business_id uuid NOT NULL,
        store_code text,
        status text NOT NULL DEFAULT 'active',
        added_by uuid,
        joined_at timestamptz NOT NULL DEFAULT now(),
        ended_at timestamptz,
        CONSTRAINT organization_locations_status_check
          CHECK (status IN (${list(ORGANIZATION_LOCATION_STATUSES)})),
        CONSTRAINT organization_locations_ended_check
          CHECK ((status = 'active') = (ended_at IS NULL))
      )
    `);
    // q957: a listing is an active location of one organization at a time.
    await queryRunner.query(`
      CREATE UNIQUE INDEX organization_locations_one_active_idx
        ON organization_locations (business_id) WHERE status = 'active'
    `);
    // A store code names one active location of its organization; case-blind,
    // because a spreadsheet's "nyc-01" and "NYC-01" are the same shop.
    await queryRunner.query(`
      CREATE UNIQUE INDEX organization_locations_store_code_idx
        ON organization_locations (organization_id, lower(store_code))
        WHERE status = 'active' AND store_code IS NOT NULL
    `);
    await queryRunner.query(
      `CREATE INDEX organization_locations_org_idx
         ON organization_locations (organization_id, status, joined_at)`,
    );

    await queryRunner.query(`
      CREATE TABLE organization_location_groups (
        id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
        organization_id uuid NOT NULL REFERENCES business_organizations (id),
        name text NOT NULL,
        created_at timestamptz NOT NULL DEFAULT now(),
        updated_at timestamptz NOT NULL DEFAULT now()
      )
    `);
    await queryRunner.query(
      `CREATE INDEX organization_location_groups_org_idx
         ON organization_location_groups (organization_id, created_at)`,
    );
    await queryRunner.query(`
      CREATE TABLE organization_location_group_members (
        group_id uuid NOT NULL REFERENCES organization_location_groups (id) ON DELETE CASCADE,
        business_id uuid NOT NULL,
        added_at timestamptz NOT NULL DEFAULT now(),
        PRIMARY KEY (group_id, business_id)
      )
    `);
    await queryRunner.query(
      `CREATE INDEX organization_location_group_members_business_idx
         ON organization_location_group_members (business_id)`,
    );

    await queryRunner.query(`
      CREATE TABLE organization_imports (
        id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
        organization_id uuid NOT NULL REFERENCES business_organizations (id),
        status text NOT NULL DEFAULT 'validated',
        rows_json jsonb NOT NULL DEFAULT '[]'::jsonb,
        problems_json jsonb NOT NULL DEFAULT '[]'::jsonb,
        results_json jsonb,
        created_by uuid,
        applied_by uuid,
        created_at timestamptz NOT NULL DEFAULT now(),
        applied_at timestamptz,
        CONSTRAINT organization_imports_status_check
          CHECK (status IN (${list(ORGANIZATION_IMPORT_STATUSES)})),
        CONSTRAINT organization_imports_rows_check CHECK (jsonb_typeof(rows_json) = 'array'),
        CONSTRAINT organization_imports_problems_check
          CHECK (jsonb_typeof(problems_json) = 'array'),
        -- Applied exactly when it carries results and an instant.
        CONSTRAINT organization_imports_applied_check CHECK (
          (status = 'applied') = (applied_at IS NOT NULL AND results_json IS NOT NULL)
        )
      )
    `);
    await queryRunner.query(
      `CREATE INDEX organization_imports_org_idx
         ON organization_imports (organization_id, created_at DESC)`,
    );

    await queryRunner.query(`
      COMMENT ON TABLE business_organizations IS
        'P101a ADS-3: feature map §27 row 1. Business-ladder grants at an organization (or one of its location groups) reach its active locations while it is active (ADR-141).'
    `);
  }

  async down(queryRunner: QueryRunner): Promise<void> {
    // Grants naming an organization or a location group would otherwise
    // outlive them as rows whose scope means nothing.
    await queryRunner.query(`
      DELETE FROM user_roles
       WHERE scope_id IN (SELECT id FROM business_organizations
                          UNION ALL SELECT id FROM organization_location_groups)
    `);
    await queryRunner.query('DROP TABLE IF EXISTS organization_imports');
    await queryRunner.query('DROP TABLE IF EXISTS organization_location_group_members');
    await queryRunner.query('DROP TABLE IF EXISTS organization_location_groups');
    await queryRunner.query('DROP TABLE IF EXISTS organization_locations');
    await queryRunner.query('DROP TABLE IF EXISTS business_organizations');
  }
}
