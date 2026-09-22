/**
 * `TS-3` · P85b — what a detector found, what model found it, and whether a
 * moderator agreed (ADR-100; feature map §31 row 4).
 *
 * Three tables, and each answers one clause of the feature-map row:
 * "**behavior/device risk scoring**" is `detection_models`, "**model
 * versioning**" is its `(key, version)` pair, and "**feedback dashboards**" is
 * `detection_feedback`. `trust_detections` is the thing they are all about.
 *
 * ## The finding is recorded before the case is opened, and once a day
 *
 * `trust_detections_unique` is `(detector, entity_type, entity_id, found_on)`,
 * which is `location_spoof_findings`' per-day rule and `rps_cheat_reports`'
 * insert-then-file order. Three consequences, all deliberate:
 *
 * - An account edited fifty times in a day produces **one** detection per
 *   detector, so a queue is not a pile.
 * - Only a row this call *inserted* is filed, so a case is opened once however
 *   many times the scan runs.
 * - A filing that failed leaves a row with `case_id NULL`, which the console
 *   shows as "not filed" — a better failure than a finding that vanished.
 *
 * There is **no `filed` boolean**: it would be exactly `case_id IS NOT NULL`,
 * and P82a's lesson is that a CHECK asserting an equivalence eventually refuses
 * a state that is true. `rps_cheat_reports` has the same shape for the same
 * reason.
 *
 * ## `detection_models` is `ai_prompts`' versioning without the prompt
 *
 * Same two indexes and the same reason for each: `(key, version)` unique so a
 * version is never rewritten, and a **partial unique on `key` where active** so
 * the database, rather than a service's care, guarantees one live model per
 * detector. Activation is therefore deactivate-then-activate, exactly as
 * `PromptStore.activate` does it.
 *
 * It ships **empty**, and unlike `ai_prompts` that is not "there is nothing to
 * say": `DEFAULT_DECEPTION_MODEL_PARAMS` is a real, argued set of weights, and
 * with no row the detector uses it and records `model_version NULL`. Seeding it
 * would make an operator's first edit look like a change to somebody's
 * decision rather than the first decision anybody made.
 *
 * ## No foreign key into `users`, `cases` or any other module's table
 *
 * `entity_id` is a uuid of whatever `entity_type` names — a user, a review, a
 * group — so there is no one table to point at, and `cases` is this module's
 * but `case_id` is filled *after* the transaction that opened it (see
 * `DetectionStore.attachCase`). `detection_feedback.detection_id` is the one
 * FK here, because both rows are this table's own.
 */

import type { MigrationInterface, QueryRunner } from 'typeorm';
import {
  CASE_ENTITY_TYPES,
  DETECTION_FEEDBACK_SOURCES,
  DETECTION_VERDICTS,
  TRUST_DETECTORS,
} from '@jeiger/contracts';

const list = (values: readonly string[]): string => values.map((value) => `'${value}'`).join(', ');

export class CreateTrustDetections1789006800000 implements MigrationInterface {
  name = 'CreateTrustDetections1789006800000';

  async up(queryRunner: QueryRunner): Promise<void> {
    /* ---------------------------------------------------- detection_models */

    await queryRunner.query(`
      CREATE TABLE detection_models (
        id          uuid        PRIMARY KEY DEFAULT gen_random_uuid(),
        key         text        NOT NULL,
        version     int         NOT NULL,
        params_json jsonb       NOT NULL DEFAULT '{}'::jsonb,
        notes       text,
        active      boolean     NOT NULL DEFAULT false,
        created_by  uuid,
        created_at  timestamptz NOT NULL DEFAULT now(),
        CONSTRAINT detection_models_version_check CHECK (version >= 1),
        CONSTRAINT detection_models_key_check CHECK (key ~ '^[a-z][a-z0-9_]*$'),
        CONSTRAINT detection_models_notes_check CHECK (notes IS NULL OR length(notes) <= 2000),
        CONSTRAINT detection_models_key_version_unique UNIQUE (key, version)
      )
    `);
    await queryRunner.query(
      `CREATE UNIQUE INDEX detection_models_one_active_per_key ON detection_models (key) WHERE active`,
    );
    await queryRunner.query(
      `CREATE INDEX detection_models_key_history_idx ON detection_models (key, version DESC)`,
    );
    await queryRunner.query(
      `COMMENT ON TABLE detection_models IS 'P85b (TS-3): the versioned parameters of a detector that is arithmetic rather than a prompt — the Deception Detector today. ai_prompts is the same pattern for the five detectors a model answers. Ships empty: with no active row the detector uses the catalogued DEFAULT_DECEPTION_MODEL_PARAMS and records model_version NULL.'`,
    );

    /* ---------------------------------------------------- trust_detections */

    await queryRunner.query(`
      CREATE TABLE trust_detections (
        id            uuid         PRIMARY KEY DEFAULT gen_random_uuid(),
        detector      text         NOT NULL,
        entity_type   text         NOT NULL,
        entity_id     uuid         NOT NULL,
        found_on      date         NOT NULL,
        score         numeric(4,3) NOT NULL,
        threshold     numeric(4,3) NOT NULL,
        detail        text         NOT NULL,
        surface       text,
        model_key     text,
        model_version int,
        case_id       uuid,
        created_at    timestamptz  NOT NULL DEFAULT now(),
        CONSTRAINT trust_detections_detector_check CHECK (detector IN (${list(TRUST_DETECTORS)})),
        CONSTRAINT trust_detections_entity_type_check CHECK (entity_type IN (${list(CASE_ENTITY_TYPES)})),
        CONSTRAINT trust_detections_score_check CHECK (score >= 0 AND score <= 1),
        CONSTRAINT trust_detections_threshold_check CHECK (threshold >= 0 AND threshold <= 1),
        CONSTRAINT trust_detections_detail_check CHECK (length(detail) BETWEEN 1 AND 500),
        CONSTRAINT trust_detections_surface_check CHECK (surface IS NULL OR length(surface) BETWEEN 1 AND 60),
        CONSTRAINT trust_detections_model_check CHECK ((model_key IS NULL) = (model_version IS NULL)),
        CONSTRAINT trust_detections_unique UNIQUE (detector, entity_type, entity_id, found_on)
      )
    `);
    await queryRunner.query(
      `CREATE INDEX trust_detections_created_idx ON trust_detections (created_at DESC)`,
    );
    await queryRunner.query(
      `CREATE INDEX trust_detections_entity_idx ON trust_detections (entity_type, entity_id)`,
    );
    await queryRunner.query(
      `CREATE INDEX trust_detections_case_idx ON trust_detections (case_id) WHERE case_id IS NOT NULL`,
    );
    await queryRunner.query(
      `COMMENT ON TABLE trust_detections IS 'P85b (TS-3): one finding per detector per subject per UTC day. Recorded before the case is opened, so a filing that failed is a row with case_id NULL rather than a finding that vanished; the per-day UNIQUE is what stops fifty edits becoming fifty cases. A detection never decides — TS-2''s actions stay the moderator''s on the case.'`,
    );
    await queryRunner.query(
      `COMMENT ON COLUMN trust_detections.detail IS 'The detector''s own sentence: numbers and facts, never a verdict, because it is shown beside the reports people wrote. Never the text that was scored — a quotation belongs on the case''s evidence, under the moderator''s own retention.'`,
    );
    await queryRunner.query(
      `COMMENT ON COLUMN trust_detections.model_version IS 'The detection_models version that scored this, or the ai_prompts version for a detector a model answers. NULL means the catalogued default was used because no version has been written.'`,
    );

    /* -------------------------------------------------- detection_feedback */

    await queryRunner.query(`
      CREATE TABLE detection_feedback (
        id           uuid        PRIMARY KEY DEFAULT gen_random_uuid(),
        detection_id uuid        NOT NULL REFERENCES trust_detections (id) ON DELETE CASCADE,
        verdict      text        NOT NULL,
        source       text        NOT NULL,
        actor_id     uuid,
        note         text,
        created_at   timestamptz NOT NULL DEFAULT now(),
        updated_at   timestamptz NOT NULL DEFAULT now(),
        CONSTRAINT detection_feedback_verdict_check CHECK (verdict IN (${list(DETECTION_VERDICTS)})),
        CONSTRAINT detection_feedback_source_check CHECK (source IN (${list(DETECTION_FEEDBACK_SOURCES)})),
        CONSTRAINT detection_feedback_note_check CHECK (note IS NULL OR length(note) <= 1000),
        CONSTRAINT detection_feedback_unique UNIQUE (detection_id)
      )
    `);
    await queryRunner.query(
      `CREATE INDEX detection_feedback_verdict_idx ON detection_feedback (verdict, created_at DESC)`,
    );
    await queryRunner.query(
      `COMMENT ON TABLE detection_feedback IS 'P85b (TS-3): whether a person agreed with a detector — feature map §31 row 4''s "feedback dashboards". One row per detection: a case decision derives one (dismissed = false_positive), and a moderator''s explicit mark replaces a derived row but never the other way round. It is the measurement that makes a threshold tunable with evidence rather than by feel.'`,
    );
  }

  async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`DROP TABLE IF EXISTS detection_feedback`);
    await queryRunner.query(`DROP TABLE IF EXISTS trust_detections`);
    await queryRunner.query(`DROP TABLE IF EXISTS detection_models`);
  }
}
