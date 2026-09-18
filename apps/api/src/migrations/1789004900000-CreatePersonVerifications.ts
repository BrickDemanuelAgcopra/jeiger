/**
 * Person verification and location spoof findings (P70 · `VER-1`, `GEO-3`,
 * `TS-3`; PDD §4 `trust`, §15; feature map §30, §4; ADR-078). Both tables are
 * `modules/trust`'s.
 *
 * - **`person_verifications`** — one attempt at a selfie (`photo`) or a
 *   government-ID (`id`) verification. The rules that move it are pure
 *   functions in `@jeiger/contracts` (`verification.ts`); what the table adds
 *   is the part only a database can promise:
 *   - **one open attempt per account and kind** (`person_verifications_open_unique`,
 *     partial on the three open statuses), so two taps on "verify" are one
 *     attempt and two reviewers can never be deciding two selfies of one person;
 *   - **a photo attempt has a selfie and an ID attempt has a provider session**,
 *     and neither has the other's evidence;
 *   - **decided ⇔ `decided_at`**, a rejection code only on a refusal, and
 *     `revoked` ⇔ `revoked_at`;
 *   - **the provider session id is unique**, which is what makes a redelivered
 *     webhook find the one row it is about.
 *   Deliberately absent: the document's number and the holder's date of birth.
 *   The provider sends both; `document_type`, `document_country` and
 *   `underage_suspected` are all JEIGER keeps (PDD §15 "ID data").
 * - **`location_spoof_findings`** — one row per account per UTC day on which a
 *   reported fix was flagged. Inserted **before** the case is filed and unique
 *   on `(user_id, finding_day)`, so a device reporting every minute opens one
 *   case a day rather than a thousand, and a failed filing is a row with
 *   `case_id IS NULL` rather than a finding that vanished (the P64 rule).
 *   No coordinates: the signals and the two measured numbers are the evidence.
 *
 * No foreign key into `users` or `media` (the module rule). Erasure is the
 * trust module's data-rights contributor.
 */

import type { MigrationInterface, QueryRunner } from 'typeorm';

export class CreatePersonVerifications1789004900000 implements MigrationInterface {
  name = 'CreatePersonVerifications1789004900000';

  async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`
      CREATE TABLE person_verifications (
        id                  uuid        PRIMARY KEY DEFAULT gen_random_uuid(),
        user_id             uuid        NOT NULL,
        kind                text        NOT NULL,
        status              text        NOT NULL,
        provider            text        NOT NULL,
        selfie_media_id     uuid,
        provider_session_id text,
        compare_score       double precision,
        underage_suspected  boolean     NOT NULL DEFAULT false,
        signals             text[]      NOT NULL DEFAULT '{}',
        document_type       text,
        document_country    text,
        rejection_code      text,
        note                text,
        decided_by          uuid,
        decided_at          timestamptz,
        revoked_at          timestamptz,
        revoked_by          uuid,
        case_id             uuid,
        created_at          timestamptz NOT NULL DEFAULT now(),
        updated_at          timestamptz NOT NULL DEFAULT now(),
        CONSTRAINT person_verifications_kind_check CHECK (kind IN ('photo', 'id')),
        CONSTRAINT person_verifications_status_check CHECK (status IN (
          'processing', 'provider_pending', 'review', 'approved', 'rejected', 'resubmit', 'expired', 'revoked'
        )),
        CONSTRAINT person_verifications_provider_check CHECK (provider ~ '^[a-z_]{1,32}$'),
        CONSTRAINT person_verifications_evidence_check CHECK (
          (kind = 'photo' AND selfie_media_id IS NOT NULL AND provider_session_id IS NULL
            AND document_type IS NULL AND document_country IS NULL)
          OR
          (kind = 'id' AND selfie_media_id IS NULL AND provider_session_id IS NOT NULL
            AND compare_score IS NULL)
        ),
        CONSTRAINT person_verifications_photo_status_check
          CHECK (kind = 'id' OR status <> 'provider_pending'),
        CONSTRAINT person_verifications_id_status_check
          CHECK (kind = 'photo' OR status <> 'processing'),
        CONSTRAINT person_verifications_score_check
          CHECK (compare_score IS NULL OR (compare_score >= 0 AND compare_score <= 1)),
        CONSTRAINT person_verifications_document_type_check CHECK (
          document_type IS NULL OR document_type IN ('PASSPORT', 'ID_CARD', 'DRIVERS_LICENSE', 'RESIDENCE_PERMIT')
        ),
        CONSTRAINT person_verifications_document_country_check
          CHECK (document_country IS NULL OR document_country ~ '^[A-Z]{2}$'),
        CONSTRAINT person_verifications_decided_check CHECK (
          (status IN ('approved', 'rejected', 'resubmit', 'expired', 'revoked')) = (decided_at IS NOT NULL)
        ),
        CONSTRAINT person_verifications_rejection_check CHECK (
          rejection_code IS NULL OR status IN ('rejected', 'resubmit')
        ),
        CONSTRAINT person_verifications_rejection_code_check CHECK (rejection_code IS NULL OR rejection_code IN (
          'face_mismatch', 'no_face', 'multiple_faces', 'poor_quality', 'not_live', 'underage',
          'document_not_accepted', 'provider_declined', 'other'
        )),
        CONSTRAINT person_verifications_revoked_check
          CHECK ((status = 'revoked') = (revoked_at IS NOT NULL)),
        CONSTRAINT person_verifications_note_check
          CHECK (note IS NULL OR char_length(note) BETWEEN 1 AND 2000)
      )
    `);
    await queryRunner.query(`
      CREATE UNIQUE INDEX person_verifications_open_unique
        ON person_verifications (user_id, kind)
        WHERE status IN ('processing', 'provider_pending', 'review')
    `);
    await queryRunner.query(`
      CREATE UNIQUE INDEX person_verifications_session_unique
        ON person_verifications (provider, provider_session_id)
        WHERE provider_session_id IS NOT NULL
    `);
    // The review queue, oldest first.
    await queryRunner.query(`
      CREATE INDEX person_verifications_queue_idx
        ON person_verifications (status, created_at, id)
    `);
    // An account's history, newest first (the retry window and the console).
    await queryRunner.query(`
      CREATE INDEX person_verifications_user_idx
        ON person_verifications (user_id, kind, created_at DESC)
    `);

    await queryRunner.query(`
      CREATE TABLE location_spoof_findings (
        id              uuid             PRIMARY KEY DEFAULT gen_random_uuid(),
        user_id         uuid             NOT NULL,
        finding_day     date             NOT NULL,
        signals         text[]           NOT NULL,
        score           integer          NOT NULL,
        speed_kmh       double precision,
        ip_distance_km  double precision,
        case_id         uuid,
        created_at      timestamptz      NOT NULL DEFAULT now(),
        CONSTRAINT location_spoof_findings_signals_check CHECK (
          cardinality(signals) BETWEEN 1 AND 3
          AND signals <@ ARRAY['impossible_velocity', 'ip_country_mismatch', 'ip_distance']::text[]
        ),
        CONSTRAINT location_spoof_findings_score_check CHECK (score >= 1)
      )
    `);
    await queryRunner.query(`
      CREATE UNIQUE INDEX location_spoof_findings_day_unique
        ON location_spoof_findings (user_id, finding_day)
    `);
  }

  async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`DROP TABLE IF EXISTS location_spoof_findings`);
    await queryRunner.query(`DROP TABLE IF EXISTS person_verifications`);
  }
}
