/**
 * P100a · `NET-1` — Pro Networks (feature map §27 row 2; ADR-135).
 *
 * - `networks` — one Pro Network: its profile (§27: "profile, logo, header,
 *   description, links"), who founded it and an administrator's decision
 *   (§27's Super Admin "Approve/manage"). The slug stays taken after a close,
 *   the group arrangement (ADR-050 §6).
 * - `network_groups` — a group's standing with a network, one row per
 *   invitation. Two partial unique indexes hold the two rules a service could
 *   only race: a group is **active in one network at a time** (q906), and one
 *   network holds at most one live row (`invited` or `active`) per group.
 *   History rows (`declined`, `removed`, `left`) stay, so a re-invitation is a
 *   new row rather than a rewrite of what happened.
 * - `media_owner_type_check` learns `network` (the P75 rule: a CHECK built from
 *   a live catalogue never widens on an older database), and the seeded
 *   `media.public_owner_types` row gains it where nobody has edited it (the
 *   `CmsMediaOwner` rule) — a network's logo is its public page.
 *
 * No foreign key from `network_groups.group_id` to `groups`: the two tables
 * belong to one module (`group`), but a group is never hard-deleted while a
 * network could still name it (ADR-050 §6), and `erase` nulls people rather
 * than rows. `network_id` does reference `networks`, which nothing deletes.
 */

import { MEDIA_OWNER_TYPES, NETWORK_GROUP_STATUSES, NETWORK_STATUSES } from '@jeiger/contracts';
import type { MigrationInterface, QueryRunner } from 'typeorm';

/** `'a', 'b'` — written from the catalogue, never by hand. */
const list = (values: readonly string[]): string => values.map((value) => `'${value}'`).join(', ');

export class CreateProNetworks1789009400000 implements MigrationInterface {
  name = 'CreateProNetworks1789009400000';

  async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`
      CREATE TABLE networks (
        id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
        slug text NOT NULL,
        name text NOT NULL,
        description text,
        status text NOT NULL DEFAULT 'pending',
        website_url text,
        links_json jsonb NOT NULL DEFAULT '[]'::jsonb,
        logo_media_id uuid,
        header_media_id uuid,
        owner_user_id uuid,
        created_by uuid,
        decided_by uuid,
        decided_at timestamptz,
        decision_note text,
        created_at timestamptz NOT NULL DEFAULT now(),
        updated_at timestamptz NOT NULL DEFAULT now(),
        CONSTRAINT networks_slug_key UNIQUE (slug),
        CONSTRAINT networks_status_check CHECK (status IN (${list(NETWORK_STATUSES)})),
        CONSTRAINT networks_links_check CHECK (jsonb_typeof(links_json) = 'array'),
        -- An administrator's decision says when it was made.
        CONSTRAINT networks_decided_check CHECK (
          (status IN ('approved', 'rejected', 'suspended')) <= (decided_at IS NOT NULL)
        )
      )
    `);
    await queryRunner.query(
      `CREATE INDEX networks_status_created_idx ON networks (status, created_at, id)`,
    );

    await queryRunner.query(`
      CREATE TABLE network_groups (
        id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
        network_id uuid NOT NULL REFERENCES networks (id),
        group_id uuid NOT NULL,
        status text NOT NULL DEFAULT 'invited',
        invited_by uuid,
        decided_by uuid,
        invited_at timestamptz NOT NULL DEFAULT now(),
        joined_at timestamptz,
        ended_at timestamptz,
        CONSTRAINT network_groups_status_check CHECK (status IN (${list(NETWORK_GROUP_STATUSES)})),
        -- Joined exactly when it was ever active; ended exactly when it is over.
        CONSTRAINT network_groups_joined_check CHECK (
          (status = 'active') <= (joined_at IS NOT NULL)
        ),
        CONSTRAINT network_groups_ended_check CHECK (
          (status IN ('invited', 'active')) = (ended_at IS NULL)
        )
      )
    `);
    // q906: a group is active in one network at a time.
    await queryRunner.query(`
      CREATE UNIQUE INDEX network_groups_one_active_idx
        ON network_groups (group_id) WHERE status = 'active'
    `);
    // One live row per network and group — an invitation is not sent twice.
    await queryRunner.query(`
      CREATE UNIQUE INDEX network_groups_live_idx
        ON network_groups (network_id, group_id) WHERE status IN ('invited', 'active')
    `);
    await queryRunner.query(
      `CREATE INDEX network_groups_network_idx ON network_groups (network_id, status, invited_at)`,
    );
    await queryRunner.query(
      `CREATE INDEX network_groups_group_idx ON network_groups (group_id, status)`,
    );
    await queryRunner.query(`
      COMMENT ON TABLE networks IS
        'P100a NET-1: feature map §27 row 2. Created pending; an administrator approves. Its network.admin grants reach its active groups only while approved (ADR-135).'
    `);

    await queryRunner.query(`ALTER TABLE media DROP CONSTRAINT media_owner_type_check`);
    await queryRunner.query(
      `ALTER TABLE media ADD CONSTRAINT media_owner_type_check CHECK (owner_type IN (${list(MEDIA_OWNER_TYPES)}))`,
    );
    await queryRunner.query(
      `UPDATE config
          SET value_json = value_json || '["network"]'::jsonb, updated_at = now()
        WHERE key = 'media.public_owner_types'
          AND scope = 'global'
          AND updated_by IS NULL
          AND NOT (value_json ? 'network')`,
    );
  }

  async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(
      `UPDATE config
          SET value_json = value_json - 'network', updated_at = now()
        WHERE key = 'media.public_owner_types'
          AND scope = 'global'
          AND updated_by IS NULL`,
    );
    await queryRunner.query(`DELETE FROM media WHERE owner_type = 'network'`);
    await queryRunner.query(`ALTER TABLE media DROP CONSTRAINT media_owner_type_check`);
    await queryRunner.query(
      `ALTER TABLE media ADD CONSTRAINT media_owner_type_check CHECK (owner_type IN (${list(
        MEDIA_OWNER_TYPES.filter((value) => value !== 'network'),
      )}))`,
    );
    await queryRunner.query('DROP TABLE IF EXISTS network_groups');
    await queryRunner.query('DROP TABLE IF EXISTS networks');
  }
}
