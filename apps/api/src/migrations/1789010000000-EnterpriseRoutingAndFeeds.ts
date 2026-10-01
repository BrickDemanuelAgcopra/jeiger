/**
 * P101b · `ADS-3` — lead routing, data feeds and multi-location analytics for
 * enterprise organizations (feature map §27 row 1; ADR-142).
 *
 * - `organization_lead_routing` — one rule set per organization: the ordered
 *   rules, the required fallback and the round-robin positions, replaced whole
 *   on every save.
 * - `organization_lead_routes` — one row per routed lead. `UNIQUE (source,
 *   source_id)` is "a lead is routed once": a redelivered event inserts
 *   nothing. Rows stay when the organization's team changes; erasure nulls the
 *   assignee.
 * - `webhook_endpoints` gains `organization_id` and the `organization` owner
 *   type — a data feed is P91c's signed webhook owned by an organization. The
 *   owner-type CHECK is re-created from the catalogue (the P75 rule) and one
 *   more pairs the column with the type, as `business_id` already is.
 * - `analytics_facts` learns the `organization` subject (re-created from
 *   `ANALYTICS_SUBJECT_TYPES`).
 * - The `business.lead_routed` template's row and copy (the P97b
 *   arrangement: rows first, then copy into untouched rows only).
 *
 * Backward-compatible with the release before it (`docs/RELEASE.md`): every
 * change adds a nullable column, a table or a CHECK value, so the previous
 * code's inserts and queries still hold — it simply never reads an
 * organization's feed or fact.
 */

import {
  ANALYTICS_SUBJECT_TYPES,
  LEAD_ROUTING_SOURCES,
  WEBHOOK_OWNER_TYPES,
} from '@jeiger/contracts';
import type { MigrationInterface, QueryRunner } from 'typeorm';

import {
  fillTemplatePlaceholders,
  insertTemplateDefaults,
} from '../modules/notification/seed/notification-template-defaults.js';

/** `'a', 'b'` — written from the catalogue, never by hand. */
const list = (values: readonly string[]): string => values.map((value) => `'${value}'`).join(', ');

export const P101B_TEMPLATE_KEYS = ['business.lead_routed'] as const;

const PRE_P101B_SUBJECTS = ANALYTICS_SUBJECT_TYPES.filter((subject) => subject !== 'organization');
const PRE_P101B_OWNERS = WEBHOOK_OWNER_TYPES.filter((owner) => owner !== 'organization');

async function writeSubjectCheck(queryRunner: QueryRunner, subjects: readonly string[]) {
  await queryRunner.query(`
    ALTER TABLE analytics_facts
      DROP CONSTRAINT analytics_facts_subject_type_check,
      ADD CONSTRAINT analytics_facts_subject_type_check CHECK (subject_type IN (${list(subjects)}))
  `);
}

async function writeOwnerTypeCheck(queryRunner: QueryRunner, owners: readonly string[]) {
  await queryRunner.query(`
    ALTER TABLE webhook_endpoints
      DROP CONSTRAINT webhook_endpoints_owner_type_check,
      ADD CONSTRAINT webhook_endpoints_owner_type_check CHECK (owner_type IN (${list(owners)}))
  `);
}

export class EnterpriseRoutingAndFeeds1789010000000 implements MigrationInterface {
  name = 'EnterpriseRoutingAndFeeds1789010000000';

  async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`
      CREATE TABLE organization_lead_routing (
        organization_id uuid PRIMARY KEY REFERENCES business_organizations (id),
        rules jsonb NOT NULL,
        fallback jsonb NOT NULL,
        cursors jsonb NOT NULL DEFAULT '{}'::jsonb,
        updated_by uuid,
        updated_at timestamptz NOT NULL DEFAULT now(),
        CONSTRAINT organization_lead_routing_rules_check CHECK (jsonb_typeof(rules) = 'array'),
        CONSTRAINT organization_lead_routing_fallback_check
          CHECK (jsonb_typeof(fallback) = 'object'),
        CONSTRAINT organization_lead_routing_cursors_check
          CHECK (jsonb_typeof(cursors) = 'object')
      )
    `);

    await queryRunner.query(`
      CREATE TABLE organization_lead_routes (
        id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
        organization_id uuid NOT NULL REFERENCES business_organizations (id),
        source text NOT NULL,
        source_id uuid NOT NULL,
        business_id uuid NOT NULL,
        rule_index int,
        rule_name text,
        assignee_user_id uuid,
        routed_at timestamptz NOT NULL DEFAULT now(),
        CONSTRAINT organization_lead_routes_source_check
          CHECK (source IN (${list(LEAD_ROUTING_SOURCES)})),
        CONSTRAINT organization_lead_routes_rule_check
          CHECK (rule_index IS NULL OR rule_index >= 0),
        -- A lead is routed once.
        CONSTRAINT organization_lead_routes_source_key UNIQUE (source, source_id)
      )
    `);
    await queryRunner.query(`
      CREATE INDEX organization_lead_routes_log_idx
        ON organization_lead_routes (organization_id, routed_at DESC, id DESC)
    `);
    await queryRunner.query(`
      CREATE INDEX organization_lead_routes_assignee_idx
        ON organization_lead_routes (assignee_user_id) WHERE assignee_user_id IS NOT NULL
    `);

    await queryRunner.query(`ALTER TABLE webhook_endpoints ADD COLUMN organization_id uuid NULL`);
    await writeOwnerTypeCheck(queryRunner, WEBHOOK_OWNER_TYPES);
    await queryRunner.query(`
      ALTER TABLE webhook_endpoints
        ADD CONSTRAINT webhook_endpoints_organization_check
          CHECK ((owner_type = 'organization') = (organization_id IS NOT NULL))
    `);
    await queryRunner.query(`
      CREATE INDEX webhook_endpoints_organization_idx ON webhook_endpoints (organization_id, created_at)
        WHERE organization_id IS NOT NULL
    `);

    await writeSubjectCheck(queryRunner, ANALYTICS_SUBJECT_TYPES);

    await insertTemplateDefaults(queryRunner);
    await fillTemplatePlaceholders(queryRunner, P101B_TEMPLATE_KEYS);
  }

  async down(queryRunner: QueryRunner): Promise<void> {
    // Facts are recomputed from the owners' rows every night.
    await queryRunner.query(`DELETE FROM analytics_facts WHERE subject_type = 'organization'`);
    await writeSubjectCheck(queryRunner, PRE_P101B_SUBJECTS);

    await queryRunner.query(`DELETE FROM webhook_endpoints WHERE owner_type = 'organization'`);
    await queryRunner.query('DROP INDEX IF EXISTS webhook_endpoints_organization_idx');
    await queryRunner.query(
      'ALTER TABLE webhook_endpoints DROP CONSTRAINT IF EXISTS webhook_endpoints_organization_check',
    );
    await writeOwnerTypeCheck(queryRunner, PRE_P101B_OWNERS);
    await queryRunner.query('ALTER TABLE webhook_endpoints DROP COLUMN IF EXISTS organization_id');

    await queryRunner.query('DROP TABLE IF EXISTS organization_lead_routes');
    await queryRunner.query('DROP TABLE IF EXISTS organization_lead_routing');
    // The template's copy stays — the `ReceptionistNotificationCopy` posture.
  }
}
