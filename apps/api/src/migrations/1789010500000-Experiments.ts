/**
 * Experiments (TASK-105a · `FLAG-1`; feature map §37 row 3; ADR-160).
 *
 * **`experiments`** — P08 left a stub (`key`, `flag_key`, `state`, an opaque
 * `definition_json`) and said P105 would alter it "when it knows their shape".
 * It now does: the opaque column becomes typed ones. The stub never had an
 * entity or a writer, so it holds no rows; `up` refuses one anyway rather
 * than invent a surface and variants for it.
 *
 * - `surface` — the catalogued place in the code the experiment runs on
 *   (`EXPERIMENT_SURFACES`). Not a CHECK: like a flag key, the catalogue is
 *   code and a row whose surface has since left it must stay readable.
 * - `variants_json` — `[{ key, weightBps }]`, frozen once started (the
 *   service's rule; a trigger would also refuse the conclude that copies a
 *   winner, so it is not one).
 * - `audience_json` — the flags' targeting vocabulary; `traffic_pct` the share
 *   of that audience let in.
 * - `goal` — the domain event counted as a conversion, or `NULL`.
 * - Lifecycle columns, held consistent by CHECKs: a draft has not started, a
 *   concluded experiment has ended, and only a concluded one names a winner.
 * - **One live experiment per surface** (`running` or `paused`): a person
 *   reads one arm per surface, and two overlapping experiments would each
 *   count people the other changed.
 *
 * **`experiment_exposures`** — the read model: one row per person per
 * experiment, the arm the *server* computed, when they were first and last
 * shown it, and when they first converted after that. One row rather than one
 * per impression because the results need nothing finer (who was in which arm,
 * and did they convert after seeing it), and a page render is not a database
 * write — the service writes at most once an hour per person per experiment
 * (a Redis guard). No foreign key to `users`: that table is identity's, and
 * erasure is this module's `DataRightsRegistry` contributor.
 */

import { EXPERIMENT_STATES, LIVE_EXPERIMENT_STATES } from '@jeiger/contracts';
import type { MigrationInterface, QueryRunner } from 'typeorm';

const list = (values: readonly string[]) => values.map((value) => `'${value}'`).join(', ');

export class Experiments1789010500000 implements MigrationInterface {
  name = 'Experiments1789010500000';

  async up(queryRunner: QueryRunner): Promise<void> {
    const [{ count }] = (await queryRunner.query(
      `SELECT count(*)::int AS count FROM experiments`,
    )) as [{ count: number }];
    if (count > 0) {
      throw new Error(
        `experiments holds ${count} stub row(s); nothing ever wrote one, so they cannot be ` +
          'given a surface and variants automatically. Inspect and remove them first.',
      );
    }

    await queryRunner.query(`
      ALTER TABLE experiments
        DROP COLUMN definition_json,
        ADD COLUMN surface       text        NOT NULL,
        ADD COLUMN name          text        NOT NULL,
        ADD COLUMN description   text,
        ADD COLUMN variants_json jsonb       NOT NULL,
        ADD COLUMN audience_json jsonb       NOT NULL DEFAULT '{}'::jsonb,
        ADD COLUMN traffic_pct   smallint    NOT NULL DEFAULT 0,
        ADD COLUMN goal          text,
        ADD COLUMN winner        text,
        ADD COLUMN started_at    timestamptz,
        ADD COLUMN ended_at      timestamptz,
        ADD COLUMN created_by    uuid,
        ADD CONSTRAINT experiments_state_check CHECK (state IN (${list(EXPERIMENT_STATES)})),
        ADD CONSTRAINT experiments_traffic_pct_check CHECK (traffic_pct BETWEEN 0 AND 100),
        ADD CONSTRAINT experiments_started_check CHECK ((state = 'draft') = (started_at IS NULL)),
        ADD CONSTRAINT experiments_ended_check CHECK ((state = 'concluded') = (ended_at IS NOT NULL)),
        ADD CONSTRAINT experiments_winner_check CHECK (winner IS NULL OR state = 'concluded')
    `);
    await queryRunner.query(
      `CREATE UNIQUE INDEX experiments_one_live ON experiments (surface)
         WHERE state IN (${list(LIVE_EXPERIMENT_STATES)})`,
    );
    await queryRunner.query(
      `COMMENT ON TABLE experiments IS 'FLAG-1 experiments (TASK-105a, ADR-160): one run on a catalogued surface.'`,
    );

    await queryRunner.query(`
      CREATE TABLE experiment_exposures (
        experiment_key   text        NOT NULL REFERENCES experiments (key) ON DELETE CASCADE,
        user_id          uuid        NOT NULL,
        variant          text        NOT NULL,
        first_exposed_at timestamptz NOT NULL DEFAULT now(),
        last_exposed_at  timestamptz NOT NULL DEFAULT now(),
        converted_at     timestamptz,
        CONSTRAINT experiment_exposures_pkey PRIMARY KEY (experiment_key, user_id),
        CONSTRAINT experiment_exposures_order_check CHECK (last_exposed_at >= first_exposed_at),
        CONSTRAINT experiment_exposures_converted_check
          CHECK (converted_at IS NULL OR converted_at >= first_exposed_at)
      )
    `);
    // Erasure and export look a person up across every experiment.
    await queryRunner.query(
      `CREATE INDEX experiment_exposures_user_idx ON experiment_exposures (user_id)`,
    );
  }

  async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`DROP TABLE experiment_exposures`);
    await queryRunner.query(`DROP INDEX experiments_one_live`);
    // Back to P08's stub: rows written since cannot be folded into an opaque
    // column without inventing its shape, so they go with the columns.
    await queryRunner.query(`DELETE FROM experiments`);
    await queryRunner.query(`
      ALTER TABLE experiments
        DROP CONSTRAINT experiments_state_check,
        DROP CONSTRAINT experiments_traffic_pct_check,
        DROP CONSTRAINT experiments_started_check,
        DROP CONSTRAINT experiments_ended_check,
        DROP CONSTRAINT experiments_winner_check,
        DROP COLUMN surface,
        DROP COLUMN name,
        DROP COLUMN description,
        DROP COLUMN variants_json,
        DROP COLUMN audience_json,
        DROP COLUMN traffic_pct,
        DROP COLUMN goal,
        DROP COLUMN winner,
        DROP COLUMN started_at,
        DROP COLUMN ended_at,
        DROP COLUMN created_by,
        ADD COLUMN definition_json jsonb NOT NULL DEFAULT '{}'::jsonb
    `);
    await queryRunner.query(
      `COMMENT ON TABLE experiments IS 'Stub for P105 (FLAG-1 experiments). definition_json is deliberately opaque: variants, cohorts and exposure logging are P105''s to shape.'`,
    );
  }
}
