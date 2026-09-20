/**
 * `sponsors` (P82 · TASK-082a; `PAGE-1`, feature map §25 row 5; ADR-090 §5).
 *
 * One table for all three scopes, because the workflow is identical and only
 * who may write differs. Two things the database holds rather than the service:
 *
 *  1. **`scope_id` is present exactly when the scope is not `global`.** A group
 *     sponsor belongs to a group; the platform's own belongs to nothing.
 *  2. **A decision is a decision.** `(status IN ('approved','rejected')) =
 *     (decided_at IS NOT NULL)`, so an approved row always says who approved it
 *     and when — the thing an auditor asks first.
 *
 * `scope_id` carries **no foreign key**, for the reason `verifications`
 * records: it points at `groups` for one scope and at nothing for another, and
 * a database cannot constrain that. The owning service deletes explicitly.
 *
 * Its own file, beside the group tables, so a group-only integration suite can
 * apply this without the business module's page tables.
 */

import { SPONSOR_SCOPES, SPONSOR_STATUSES } from '@jeiger/contracts';
import type { MigrationInterface, QueryRunner } from 'typeorm';

const list = (values: readonly string[]) => values.map((value) => `'${value}'`).join(', ');

export class CreateSponsors1789006320000 implements MigrationInterface {
  name = 'CreateSponsors1789006320000';

  async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`
      CREATE TABLE sponsors (
        id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
        scope text NOT NULL,
        scope_id uuid,
        name text NOT NULL,
        logo_media_id uuid NOT NULL,
        url text,
        description text,
        position integer NOT NULL DEFAULT 0,
        status text NOT NULL DEFAULT 'pending',
        decision_note text,
        decided_by uuid,
        decided_at timestamptz,
        created_by uuid,
        created_at timestamptz NOT NULL DEFAULT now(),
        updated_at timestamptz NOT NULL DEFAULT now(),
        CONSTRAINT sponsors_scope_check CHECK (scope IN (${list(SPONSOR_SCOPES)})),
        CONSTRAINT sponsors_status_check CHECK (status IN (${list(SPONSOR_STATUSES)})),
        -- 1. A group or network sponsor names its page; the platform's names none.
        CONSTRAINT sponsors_scope_id_check CHECK ((scope = 'global') = (scope_id IS NULL)),
        -- 2. A decision says who made it and when.
        CONSTRAINT sponsors_decided_check CHECK (
          (status IN ('approved', 'rejected')) = (decided_at IS NOT NULL)
        )
      )
    `);

    await queryRunner.query(`
      CREATE INDEX sponsors_scope_idx ON sponsors (scope, scope_id, status, position)
    `);
    await queryRunner.query(`
      CREATE INDEX sponsors_status_created_idx ON sponsors (status, created_at)
    `);
    await queryRunner.query(`
      COMMENT ON TABLE sponsors IS
        'P82 PAGE-1: feature map §25 row 5. Ships pending and shows nobody until an administrator approves it; network is catalogued and unreachable until NET-1.'
    `);
  }

  async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query('DROP TABLE IF EXISTS sponsors');
  }
}
