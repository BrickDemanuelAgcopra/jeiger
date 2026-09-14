/**
 * Organizer decisions and round windows on `proposal_rounds` — P47 · TASK-047
 * (`CS-6`; PDD §8.2, §21 `event.counter_proposal_max_rounds`,
 * `event.invite_expiry_hours`; ADR-055).
 *
 * ## Three properties this establishes
 *
 * 1. **Every round has a window.** `expires_at` is when an undecided
 *    counter-proposal lapses; the service writes it from
 *    `event.invite_expiry_hours` and a delayed job re-checks it under the event
 *    lock. The column **default** (72 h, PDD §21's default) exists only so the
 *    release before this one — which inserts rounds without the column — keeps
 *    working if this deploy is rolled back (`helm rollback` runs no migration).
 *    Rows written before this migration are backfilled from `created_at`.
 * 2. **Only a person's decision names a person.** `decided_by` is set only on an
 *    `approved` or `rejected` round; an `expired` round was decided by the
 *    clock. The column is erased by `CostShareDataRightsContributor`.
 * 3. **The transition log accepts the loop's two new triggers.**
 *    `event_state_transitions_participant_values_check` is rebuilt from
 *    `PARTICIPANT_TRIGGERS`, which gains `terms_changed` and `round_expired`.
 *
 * ## Down
 *
 * The log is append-only, so rows carrying the new triggers cannot be removed;
 * the older constraint is restored `NOT VALID`, which checks new writes (the
 * older release makes none of those) without refusing the history.
 */

import type { MigrationInterface, QueryRunner } from 'typeorm';

import { EVENT_PARTICIPANT_STATUSES, PARTICIPANT_TRIGGERS } from '@jeiger/contracts';

/** `'a', 'b'` — written from the catalogue, never by hand. */
const list = (values: readonly string[]): string => values.map((value) => `'${value}'`).join(', ');

/** The triggers the P45/P46 constraint was built from. */
const P46_PARTICIPANT_TRIGGERS = PARTICIPANT_TRIGGERS.filter(
  (trigger) => trigger !== 'terms_changed' && trigger !== 'round_expired',
);

function participantValuesCheck(triggers: readonly string[]): string {
  return `CHECK (
    subject <> 'participant'
    OR (from_state IN (${list(EVENT_PARTICIPANT_STATUSES)})
        AND to_state IN (${list(EVENT_PARTICIPANT_STATUSES)})
        AND trigger IN (${list(triggers)}))
  )`;
}

export class ProposalRoundDecisions1789002900000 implements MigrationInterface {
  name = 'ProposalRoundDecisions1789002900000';

  async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`ALTER TABLE proposal_rounds ADD COLUMN expires_at timestamptz`);
    await queryRunner.query(
      `UPDATE proposal_rounds SET expires_at = created_at + interval '72 hours' WHERE expires_at IS NULL`,
    );
    await queryRunner.query(`
      ALTER TABLE proposal_rounds
        ALTER COLUMN expires_at SET DEFAULT (now() + interval '72 hours'),
        ALTER COLUMN expires_at SET NOT NULL,
        -- Property 2.
        ADD CONSTRAINT proposal_rounds_decided_by_check
          CHECK (decided_by IS NULL OR status IN ('approved', 'rejected'))
    `);
    await queryRunner.query(`
      CREATE INDEX proposal_rounds_pending_expiry_idx
        ON proposal_rounds (expires_at) WHERE status = 'pending'
    `);
    await queryRunner.query(`
      CREATE INDEX proposal_rounds_decided_by_idx
        ON proposal_rounds (decided_by) WHERE decided_by IS NOT NULL
    `);

    // Property 3.
    await queryRunner.query(`
      ALTER TABLE event_state_transitions
        DROP CONSTRAINT event_state_transitions_participant_values_check,
        ADD CONSTRAINT event_state_transitions_participant_values_check
          ${participantValuesCheck(PARTICIPANT_TRIGGERS)}
    `);
  }

  async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`
      ALTER TABLE event_state_transitions
        DROP CONSTRAINT IF EXISTS event_state_transitions_participant_values_check,
        ADD CONSTRAINT event_state_transitions_participant_values_check
          ${participantValuesCheck(P46_PARTICIPANT_TRIGGERS)} NOT VALID
    `);
    await queryRunner.query(`DROP INDEX IF EXISTS proposal_rounds_decided_by_idx`);
    await queryRunner.query(`DROP INDEX IF EXISTS proposal_rounds_pending_expiry_idx`);
    await queryRunner.query(`
      ALTER TABLE proposal_rounds
        DROP CONSTRAINT IF EXISTS proposal_rounds_decided_by_check,
        DROP COLUMN IF EXISTS expires_at
    `);
  }
}
