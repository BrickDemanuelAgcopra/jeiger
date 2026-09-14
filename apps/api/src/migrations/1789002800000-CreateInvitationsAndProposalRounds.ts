/**
 * Invitation tokens and `proposal_rounds` — P46 · TASK-046 (`CS-4`, `CS-5`;
 * PDD §5.2, §8.2, §8.4, §15; ADR-054).
 *
 * ## Four properties this establishes
 *
 * 1. **A token hash names one participant, platform-wide.** A partial unique
 *    index on `event_participants.invite_token_hash` — the lookup that answers
 *    `GET /i/:eventId?t=…` — so two participants can never share a link, even
 *    across events, and a forged token finds nothing. The hash is SHA-256 hex,
 *    and a CHECK says so: a plaintext token written here by mistake is refused.
 * 2. **A token is spent at most once, and only a token that exists can be.**
 *    `invite_token_used_at` is set by the first answer, by link or in-app, and a
 *    CHECK refuses it on a row with no hash. The service re-reads it under the
 *    event row lock, which is what turns a second use into a 409.
 * 3. **A counter-proposal proposes something.** `proposal_rounds` holds PDD
 *    §5.2's columns; a row with no percentage, no time and no venue is refused,
 *    as is a percentage outside 0..100, a kind or status outside the
 *    catalogue, and a second row for the same participant and round.
 * 4. **A decision says when, exactly while it is one.** `decided_at` is set iff
 *    the status is no longer `pending` (P47 writes the decisions).
 *
 * It also fills the three invitation templates' placeholder rows on a database
 * migrated before their copy existed — only rows no administrator has touched
 * (`fillTemplatePlaceholders`).
 *
 * ## Foreign keys
 *
 * `proposal_rounds` is cost-share's table and points at the event module's rows
 * with `ON DELETE CASCADE`: an event or a participant is only deleted while the
 * event is a draft, before any round can exist.
 */

import type { MigrationInterface, QueryRunner } from 'typeorm';

import { PROPOSAL_ROUND_KINDS, PROPOSAL_ROUND_STATUSES } from '@jeiger/contracts';

import { fillTemplatePlaceholders } from '../modules/notification/seed/notification-template-defaults.js';

/** `'a', 'b'` — written from the catalogue, never by hand. */
const list = (values: readonly string[]): string => values.map((value) => `'${value}'`).join(', ');

const INVITATION_TEMPLATE_KEYS = [
  'new.event_invitation',
  'new.event_counter_proposal',
  'new.event_decision',
] as const;

export class CreateInvitationsAndProposalRounds1789002800000 implements MigrationInterface {
  name = 'CreateInvitationsAndProposalRounds1789002800000';

  async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`
      ALTER TABLE event_participants
        ADD COLUMN invite_token_used_at timestamptz,
        -- Property 1.
        ADD CONSTRAINT event_participants_token_hash_check
          CHECK (invite_token_hash IS NULL OR invite_token_hash ~ '^[0-9a-f]{64}$'),
        -- Property 2.
        ADD CONSTRAINT event_participants_token_used_check
          CHECK (invite_token_used_at IS NULL OR invite_token_hash IS NOT NULL)
    `);
    await queryRunner.query(`
      CREATE UNIQUE INDEX event_participants_invite_token_key
        ON event_participants (invite_token_hash) WHERE invite_token_hash IS NOT NULL
    `);

    await queryRunner.query(`
      CREATE TABLE proposal_rounds (
        id                  uuid        PRIMARY KEY DEFAULT gen_random_uuid(),
        event_id            uuid        NOT NULL REFERENCES events(id) ON DELETE CASCADE,
        participant_id      uuid        NOT NULL REFERENCES event_participants(id) ON DELETE CASCADE,
        round_no            smallint    NOT NULL,
        kind                text        NOT NULL,
        proposed_pct        smallint,
        proposed_starts_at  timestamptz,
        proposed_venue_id   uuid,
        status              text        NOT NULL DEFAULT 'pending',
        decided_by          uuid,
        decided_at          timestamptz,
        created_at          timestamptz NOT NULL DEFAULT now(),
        -- Property 3.
        CONSTRAINT proposal_rounds_round_check CHECK (round_no >= 1),
        CONSTRAINT proposal_rounds_kind_check CHECK (kind IN (${list(PROPOSAL_ROUND_KINDS)})),
        CONSTRAINT proposal_rounds_status_check
          CHECK (status IN (${list(PROPOSAL_ROUND_STATUSES)})),
        CONSTRAINT proposal_rounds_pct_check
          CHECK (proposed_pct IS NULL OR proposed_pct BETWEEN 0 AND 100),
        CONSTRAINT proposal_rounds_proposes_check
          CHECK (proposed_pct IS NOT NULL OR proposed_starts_at IS NOT NULL
                 OR proposed_venue_id IS NOT NULL),
        CONSTRAINT proposal_rounds_unique UNIQUE (participant_id, round_no),
        -- Property 4.
        CONSTRAINT proposal_rounds_decided_check
          CHECK ((status = 'pending') = (decided_at IS NULL))
      )
    `);
    await queryRunner.query(`
      CREATE INDEX proposal_rounds_event_idx ON proposal_rounds (event_id, created_at)
    `);

    await fillTemplatePlaceholders(queryRunner, INVITATION_TEMPLATE_KEYS);
  }

  async down(queryRunner: QueryRunner): Promise<void> {
    // The copy stays: a template row is administrator-owned once it exists, and
    // an older release fires none of these keys.
    await queryRunner.query(`DROP TABLE IF EXISTS proposal_rounds`);
    await queryRunner.query(`DROP INDEX IF EXISTS event_participants_invite_token_key`);
    await queryRunner.query(`
      ALTER TABLE event_participants
        DROP CONSTRAINT IF EXISTS event_participants_token_used_check,
        DROP CONSTRAINT IF EXISTS event_participants_token_hash_check,
        DROP COLUMN IF EXISTS invite_token_used_at
    `);
  }
}
