/**
 * `analytics_facts` and `analytics_rollup_runs` — the read store every
 * dashboard draws from (P89 · `ANA-1`, `HOME-6`, `CS-9`, `MON-5`; PDD §5.1:
 * "roll older analytics into Postgres aggregates").
 *
 * ## One narrow fact table, not a table per dashboard
 *
 * A fact is a metric, a subject, at most one dimension, a currency when it is
 * money, a UTC bucket and a value. Four audiences read the same facts cut
 * differently — a business its own page views, the platform everybody's — and
 * a table per dashboard would be a second copy of each number to drift. The
 * metric vocabulary lives in `@jeiger/contracts` (`ANALYTICS_METRICS`), not in
 * a CHECK: it grows every time a module gains a figure, and a CHECK built from
 * a live catalogue never widens on a long-lived database (P75).
 *
 * ## Recomputed, never incremented
 *
 * `source` names who wrote the row, and a rollup **replaces** exactly its own
 * rows for a bucket in one transaction. Running a day twice writes the same
 * rows; a late event is picked up by the next pass rather than lost.
 *
 * ## "Not measured" is a row in `analytics_rollup_runs`
 *
 * A day a source never ran, or ran and failed, must read as `null` rather than
 * zero. `succeeded_at` is the last successful computation of that bucket by
 * that source and is never cleared by a failure: a failing recompute leaves
 * yesterday's figures and yesterday's `succeeded_at` in place, and records
 * `failed_at`/`error` beside them so the console can say why a number is stale.
 *
 * ## No account, no address
 *
 * A subject is a business, a group, a product or the platform. No fact names a
 * person, so nothing here is personal data and no erasure contributor is
 * needed (ADR-115 §2).
 */

import type { MigrationInterface, QueryRunner } from 'typeorm';
import {
  ANALYTICS_DIMENSIONS,
  ANALYTICS_GRAINS,
  ANALYTICS_SOURCES,
  ANALYTICS_SUBJECT_TYPES,
} from '@jeiger/contracts';

const list = (values: readonly string[]): string => values.map((value) => `'${value}'`).join(', ');

export class CreateAnalyticsFacts1789007900000 implements MigrationInterface {
  name = 'CreateAnalyticsFacts1789007900000';

  async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`
      CREATE TABLE analytics_facts (
        grain        text        NOT NULL,
        bucket_start timestamptz NOT NULL,
        source       text        NOT NULL,
        metric       text        NOT NULL,
        subject_type text        NOT NULL,
        subject_id   uuid,
        dim_key      text,
        dim_value    text,
        currency     char(3),
        value        bigint      NOT NULL,
        computed_at  timestamptz NOT NULL DEFAULT now(),
        CONSTRAINT analytics_facts_grain_check CHECK (grain IN (${list(ANALYTICS_GRAINS)})),
        CONSTRAINT analytics_facts_source_check CHECK (source IN (${list(ANALYTICS_SOURCES)})),
        CONSTRAINT analytics_facts_subject_type_check
          CHECK (subject_type IN (${list(ANALYTICS_SUBJECT_TYPES)})),
        CONSTRAINT analytics_facts_dim_key_check CHECK (dim_key IN (${list(ANALYTICS_DIMENSIONS)})),
        -- A platform fact is about nobody in particular; every other one names its subject.
        CONSTRAINT analytics_facts_subject_check
          CHECK ((subject_type = 'platform') = (subject_id IS NULL)),
        CONSTRAINT analytics_facts_dimension_check
          CHECK ((dim_key IS NULL) = (dim_value IS NULL)),
        CONSTRAINT analytics_facts_currency_check CHECK (currency ~ '^[A-Z]{3}$'),
        -- A bucket starts on its own boundary, in UTC, so two writers cannot disagree about it.
        CONSTRAINT analytics_facts_bucket_check
          CHECK (bucket_start = date_trunc(grain, bucket_start, 'UTC'))
      )
    `);
    await queryRunner.query(`
      CREATE UNIQUE INDEX analytics_facts_identity_key ON analytics_facts
        (grain, bucket_start, metric, subject_type, subject_id, dim_key, dim_value, currency)
        NULLS NOT DISTINCT
    `);
    // A dashboard: one subject, a handful of metrics, a range of days.
    await queryRunner.query(`
      CREATE INDEX analytics_facts_subject_idx ON analytics_facts
        (subject_type, subject_id, grain, metric, bucket_start)
    `);
    // A rollup replacing its own rows for one bucket.
    await queryRunner.query(`
      CREATE INDEX analytics_facts_source_idx ON analytics_facts (source, grain, bucket_start)
    `);
    await queryRunner.query(
      `COMMENT ON TABLE analytics_facts IS 'ANA-1 read store: one row per metric, subject, dimension, currency and UTC bucket. Replaced whole per source and bucket by the rollups, never incremented. Names no person.'`,
    );

    await queryRunner.query(`
      CREATE TABLE analytics_rollup_runs (
        grain        text        NOT NULL,
        bucket_start timestamptz NOT NULL,
        source       text        NOT NULL,
        succeeded_at timestamptz,
        facts        integer     NOT NULL DEFAULT 0,
        failed_at    timestamptz,
        error        text,
        PRIMARY KEY (grain, bucket_start, source),
        CONSTRAINT analytics_rollup_runs_grain_check CHECK (grain IN (${list(ANALYTICS_GRAINS)})),
        CONSTRAINT analytics_rollup_runs_source_check CHECK (source IN (${list(ANALYTICS_SOURCES)})),
        CONSTRAINT analytics_rollup_runs_ran_check
          CHECK (succeeded_at IS NOT NULL OR failed_at IS NOT NULL),
        CONSTRAINT analytics_rollup_runs_error_check CHECK ((failed_at IS NULL) = (error IS NULL)),
        CONSTRAINT analytics_rollup_runs_facts_check CHECK (facts >= 0)
      )
    `);
    await queryRunner.query(
      `COMMENT ON TABLE analytics_rollup_runs IS 'Which source has answered for which bucket. succeeded_at survives a later failure, so a failing recompute leaves the last good figures readable and says why they are stale.'`,
    );
  }

  async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`DROP TABLE analytics_rollup_runs`);
    await queryRunner.query(`DROP TABLE analytics_facts`);
  }
}
