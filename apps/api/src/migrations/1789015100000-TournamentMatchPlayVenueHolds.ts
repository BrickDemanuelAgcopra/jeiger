/**
 * Golf match play and summed bowling teams — TASK-247b (`TRN-6`, `TRN-10`;
 * PRD §12 q1408–q1413). The tournament half; `1789015110000-VenueTournamentBookings`
 * is the restaurant half (split by owning table, so a suite that builds only one
 * module's schema applies only its own migration).
 *
 * ## What changes
 *
 * | object | change |
 * |---|---|
 * | `tournament_audit_action_check` | re-created from `TOURNAMENT_AUDIT_ACTIONS` (adds `golf_match_card_recorded`, `venue_hold_requested`, `venue_hold_withdrawn`) |
 * | `tournament_scorecards_scores_check` | 18 → 60 scores: a summed bowling team's card is every member's series (5 × 12, q1411) |
 * | `tournament_golf_match_cards` | new: one card per golf match-play match — each side's players, their entered index and strokes per hole (q1408) |
 *
 * **Backward-compatible with the release before.** A widened CHECK, a CHECK
 * that only widens and a table it never reads. Nothing is seeded (q1377:
 * presets naming match play or summed teams ship a release later, TASK-247c).
 * `down` refuses while a match card, a new audit row or a card over 18 scores
 * exists, and otherwise restores what `up` changed.
 */

import type { MigrationInterface, QueryRunner } from 'typeorm';
import { TOURNAMENT_AUDIT_ACTIONS } from '@jeiger/contracts';

// Nothing but the class is exported: TypeORM loads every exported function of
// a migration file as a migration.

/** `'a', 'b'` — written from the catalogue, never by hand. */
const list = (values: readonly string[]): string => values.map((value) => `'${value}'`).join(', ');

const NEW_AUDIT_ACTIONS: readonly string[] = [
  'golf_match_card_recorded',
  'venue_hold_requested',
  'venue_hold_withdrawn',
];
const R4_AUDIT_ACTIONS = TOURNAMENT_AUDIT_ACTIONS.filter(
  (action) => !NEW_AUDIT_ACTIONS.includes(action),
);

export class TournamentMatchPlayVenueHolds1789015100000 implements MigrationInterface {
  name = 'TournamentMatchPlayVenueHolds1789015100000';

  async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`
      ALTER TABLE tournament_audit
        DROP CONSTRAINT tournament_audit_action_check,
        ADD CONSTRAINT tournament_audit_action_check CHECK (action IN (${list(TOURNAMENT_AUDIT_ACTIONS)}))
    `);
    await queryRunner.query(`
      ALTER TABLE tournament_scorecards
        DROP CONSTRAINT tournament_scorecards_scores_check,
        ADD CONSTRAINT tournament_scorecards_scores_check
          CHECK (cardinality(scores) <= 60 AND 0 <= ALL (scores) AND 300 >= ALL (scores))
    `);
    await queryRunner.query(
      `CREATE TABLE tournament_golf_match_cards (
         match_id uuid PRIMARY KEY REFERENCES tournament_matches (id) ON DELETE CASCADE,
         tournament_id uuid NOT NULL REFERENCES tournaments (id) ON DELETE CASCADE,
         division_id uuid NOT NULL REFERENCES tournament_divisions (id) ON DELETE CASCADE,
         sides jsonb NOT NULL,
         version int NOT NULL DEFAULT 0,
         recorded_by uuid,
         recorded_at timestamptz,
         created_at timestamptz NOT NULL DEFAULT now(),
         updated_at timestamptz NOT NULL DEFAULT now(),
         CONSTRAINT tournament_golf_match_cards_sides_check
           CHECK (jsonb_typeof(sides) = 'object' AND sides ? 'a' AND sides ? 'b'),
         CONSTRAINT tournament_golf_match_cards_version_check CHECK (version >= 0)
       )`,
    );
    await queryRunner.query(
      `CREATE INDEX tournament_golf_match_cards_division_idx
         ON tournament_golf_match_cards (division_id)`,
    );
  }

  async down(queryRunner: QueryRunner): Promise<void> {
    const used = (await queryRunner.query(
      `SELECT (SELECT count(*) FROM tournament_golf_match_cards)
            + (SELECT count(*) FROM tournament_scorecards WHERE cardinality(scores) > 18)
            + (SELECT count(*) FROM tournament_audit WHERE action = ANY($1::text[])) AS n`,
      [[...NEW_AUDIT_ACTIONS]],
    )) as { n: string }[];
    if (Number(used[0]?.n ?? 0) > 0) {
      throw new Error(
        'Golf match cards, summed team cards or their audit rows exist; reverting would orphan them.',
      );
    }
    await queryRunner.query(`DROP TABLE IF EXISTS tournament_golf_match_cards`);
    await queryRunner.query(`
      ALTER TABLE tournament_scorecards
        DROP CONSTRAINT tournament_scorecards_scores_check,
        ADD CONSTRAINT tournament_scorecards_scores_check
          CHECK (cardinality(scores) <= 18 AND 0 <= ALL (scores) AND 300 >= ALL (scores))
    `);
    await queryRunner.query(`
      ALTER TABLE tournament_audit
        DROP CONSTRAINT tournament_audit_action_check,
        ADD CONSTRAINT tournament_audit_action_check CHECK (action IN (${list(R4_AUDIT_ACTIONS)}))
    `);
  }
}
