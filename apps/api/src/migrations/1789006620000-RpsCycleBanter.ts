/**
 * `AI-1`, `RPS-8` · P84c — the trash-talk bot's line, on the cycle it is about
 * (ADR-098).
 *
 * Its own file beside `1789003300000-CreateRpsTables`, the P67 rule: a column
 * added to a table another migration created goes in a migration of its own,
 * so an integration suite that borrows `rps_cycles` without this feature can
 * apply one and not the other.
 *
 * ## Why a column at all, when the room could generate its own
 *
 * The room is a view (ADR-067), and a line generated inside it would be
 * generated **again** by every room instance, every restart and every
 * reconnection — one vendor call per viewing rather than one per cycle, and two
 * players shown two different jokes about the same hand. A column makes it one
 * call for ever, and makes a player who reconnects mid-match read the same line
 * their opponent is already looking at.
 *
 * ## Two CHECKs, and each refuses a row that would claim something untrue
 *
 * `banter` and `banter_at` are written together, because "when was this said"
 * is the only way to tell a line the bot has not written *yet* from one it
 * declined to write. And a line may only exist on a **resolved** cycle: the
 * prompt is grounded in how the cycle ended, so banter beside a `resolved_at`
 * of `NULL` would be a sentence about an outcome that had not happened.
 */

import type { MigrationInterface, QueryRunner } from 'typeorm';

export class RpsCycleBanter1789006620000 implements MigrationInterface {
  name = 'RpsCycleBanter1789006620000';

  async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`ALTER TABLE rps_cycles ADD COLUMN banter text NULL`);
    await queryRunner.query(`ALTER TABLE rps_cycles ADD COLUMN banter_at timestamptz NULL`);

    await queryRunner.query(
      `ALTER TABLE rps_cycles ADD CONSTRAINT rps_cycles_banter_shape_check
         CHECK ((banter IS NULL) = (banter_at IS NULL))`,
    );
    await queryRunner.query(
      `ALTER TABLE rps_cycles ADD CONSTRAINT rps_cycles_banter_resolved_check
         CHECK (banter IS NULL OR resolved_at IS NOT NULL)`,
    );

    await queryRunner.query(
      `COMMENT ON COLUMN rps_cycles.banter IS 'P84c: the trash-talk bot''s one line about this cycle, or NULL. Platform copy shown to BOTH seats, never a message from one player to the other (PRD §12 q340) — which is why it hangs off the cycle rather than the emote relay. Written once, by a job, after the cycle resolved; a line is never rewritten and never cleared.'`,
    );
    await queryRunner.query(
      `COMMENT ON COLUMN rps_cycles.banter_at IS 'When the line was written. Written with the line, so "the bot has not answered yet" and "the bot declined" are distinguishable.'`,
    );
  }

  async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(
      `ALTER TABLE rps_cycles DROP CONSTRAINT IF EXISTS rps_cycles_banter_resolved_check`,
    );
    await queryRunner.query(
      `ALTER TABLE rps_cycles DROP CONSTRAINT IF EXISTS rps_cycles_banter_shape_check`,
    );
    await queryRunner.query(`ALTER TABLE rps_cycles DROP COLUMN IF EXISTS banter_at`);
    await queryRunner.query(`ALTER TABLE rps_cycles DROP COLUMN IF EXISTS banter`);
  }
}
