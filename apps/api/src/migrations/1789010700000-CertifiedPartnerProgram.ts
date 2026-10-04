/**
 * The Certified Partner Program — P106a · TASK-106a (`MON-3`; feature map §39;
 * ADR-162).
 *
 * ## What one row is
 *
 * | table | what one row is |
 * |---|---|
 * | `certified_programs` | one program, for one service category |
 * | `certifications` | one business's application to one program, and its standing since |
 * | `certification_audits` | one audit of an application: a result per criterion (append-only) |
 * | `referral_jobs` | one lead a certified member won through JEIGER, and what it was worth |
 * | `referral_commission_entries` | one step of a job's commission — a charge or a claw-back (append-only) |
 *
 * ## What the database holds
 *
 * 1. **One program per category** (`UNIQUE (category_id)`): "the program for
 *    Plumbing" is a lookup, and a closed program is reopened rather than
 *    duplicated.
 * 2. **One live certification per business and program** — a partial unique
 *    index over the live states. A rejected, revoked or withdrawn row stays as
 *    history and a new application is a new row.
 * 3. **A certification's life is its timestamps.** A certified or suspended
 *    row says when it was first certified.
 * 4. **One job per lead** (`UNIQUE (lead_id)`): the `service_lead.updated`
 *    redelivery opens nothing twice.
 * 5. **A job's value and currency come together**, and a job awaiting its
 *    value has neither. The fee terms are fixed at the first report and never
 *    change (`referral_jobs_terms_frozen`).
 * 6. **Audits and commission entries are append-only** — triggers refuse
 *    `UPDATE`, `DELETE` and `TRUNCATE`, the ledger rule (CLAUDE.md).
 *
 * ## No foreign keys across modules
 *
 * `category_id` (taxonomy), `business_id` (business), `lead_id` (services) and
 * the `*_by` accounts are other modules' rows — the P43 position. Inside the
 * module every reference is a foreign key.
 */

import type { MigrationInterface, QueryRunner } from 'typeorm';
import {
  CERTIFICATION_STATES,
  CERTIFIED_PROGRAM_STATES,
  COMMISSION_ENTRY_CAUSES,
  COMMISSION_ENTRY_KINDS,
  LIVE_CERTIFICATION_STATES,
  REFERRAL_JOB_STATES,
} from '@jeiger/contracts';

/** `'a', 'b'` — written from the catalogue, never by hand. */
const list = (values: readonly string[]): string => values.map((value) => `'${value}'`).join(', ');

const APPEND_ONLY = ['certification_audits', 'referral_commission_entries'] as const;

export class CertifiedPartnerProgram1789010700000 implements MigrationInterface {
  name = 'CertifiedPartnerProgram1789010700000';

  async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`
      CREATE TABLE certified_programs (
        id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
        category_id uuid NOT NULL,
        name text NOT NULL CHECK (char_length(name) BETWEEN 1 AND 120),
        description text CHECK (description IS NULL OR char_length(description) <= 2000),
        badge_label text NOT NULL CHECK (char_length(badge_label) BETWEEN 1 AND 40),
        criteria_json jsonb NOT NULL CHECK (jsonb_typeof(criteria_json) = 'array'
          AND jsonb_array_length(criteria_json) BETWEEN 1 AND 20),
        estimates_json jsonb NOT NULL DEFAULT '[]' CHECK (jsonb_typeof(estimates_json) = 'array'),
        state text NOT NULL DEFAULT 'draft',
        created_by uuid,
        created_at timestamptz NOT NULL DEFAULT now(),
        updated_at timestamptz NOT NULL DEFAULT now(),
        CONSTRAINT certified_programs_category_unique UNIQUE (category_id),
        CONSTRAINT certified_programs_state_check CHECK (state IN (${list(CERTIFIED_PROGRAM_STATES)}))
      )
    `);

    await queryRunner.query(`
      CREATE TABLE certifications (
        id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
        program_id uuid NOT NULL REFERENCES certified_programs (id),
        business_id uuid NOT NULL,
        state text NOT NULL DEFAULT 'applied',
        reason text CHECK (reason IS NULL OR char_length(reason) BETWEEN 1 AND 1000),
        applied_by uuid,
        applied_at timestamptz NOT NULL DEFAULT now(),
        certified_at timestamptz,
        decided_at timestamptz,
        updated_at timestamptz NOT NULL DEFAULT now(),
        CONSTRAINT certifications_state_check CHECK (state IN (${list(CERTIFICATION_STATES)})),
        CONSTRAINT certifications_certified_has_instant
          CHECK (state NOT IN ('certified', 'suspended') OR certified_at IS NOT NULL)
      )
    `);
    await queryRunner.query(`
      CREATE UNIQUE INDEX certifications_one_live ON certifications (program_id, business_id)
      WHERE state IN (${list(LIVE_CERTIFICATION_STATES)})
    `);
    await queryRunner.query(
      `CREATE INDEX certifications_business ON certifications (business_id, applied_at DESC)`,
    );
    await queryRunner.query(
      `CREATE INDEX certifications_program_state ON certifications (program_id, state)`,
    );

    await queryRunner.query(`
      CREATE TABLE certification_audits (
        id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
        certification_id uuid NOT NULL REFERENCES certifications (id),
        results_json jsonb NOT NULL CHECK (jsonb_typeof(results_json) = 'array'
          AND jsonb_array_length(results_json) BETWEEN 1 AND 20),
        note text CHECK (note IS NULL OR char_length(note) <= 2000),
        passed boolean NOT NULL,
        audited_at timestamptz NOT NULL DEFAULT now()
      )
    `);
    await queryRunner.query(
      `CREATE INDEX certification_audits_certification ON certification_audits (certification_id, audited_at)`,
    );

    await queryRunner.query(`
      CREATE TABLE referral_jobs (
        id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
        program_id uuid NOT NULL REFERENCES certified_programs (id),
        certification_id uuid NOT NULL REFERENCES certifications (id),
        business_id uuid NOT NULL,
        lead_id uuid NOT NULL,
        state text NOT NULL DEFAULT 'awaiting_value',
        region char(2),
        value_minor bigint CHECK (value_minor IS NULL OR value_minor >= 0),
        currency char(3),
        fee_terms_json jsonb,
        reported_by uuid,
        reported_at timestamptz,
        dispute_reason text CHECK (dispute_reason IS NULL OR char_length(dispute_reason) BETWEEN 1 AND 1000),
        disputed_at timestamptz,
        resolution_note text CHECK (resolution_note IS NULL OR char_length(resolution_note) BETWEEN 1 AND 1000),
        won_at timestamptz NOT NULL,
        created_at timestamptz NOT NULL DEFAULT now(),
        updated_at timestamptz NOT NULL DEFAULT now(),
        CONSTRAINT referral_jobs_lead_unique UNIQUE (lead_id),
        CONSTRAINT referral_jobs_state_check CHECK (state IN (${list(REFERRAL_JOB_STATES)})),
        CONSTRAINT referral_jobs_value_with_currency
          CHECK ((value_minor IS NULL) = (currency IS NULL)),
        CONSTRAINT referral_jobs_awaiting_has_no_value
          CHECK ((state = 'awaiting_value') = (reported_at IS NULL)),
        CONSTRAINT referral_jobs_reported_has_value
          CHECK ((reported_at IS NULL) = (value_minor IS NULL)),
        CONSTRAINT referral_jobs_disputed_has_reason
          CHECK (state <> 'disputed' OR (dispute_reason IS NOT NULL AND disputed_at IS NOT NULL))
      )
    `);
    await queryRunner.query(
      `CREATE INDEX referral_jobs_business ON referral_jobs (business_id, id DESC)`,
    );
    await queryRunner.query(`CREATE INDEX referral_jobs_state ON referral_jobs (state, id DESC)`);
    await queryRunner.query(`
      CREATE FUNCTION referral_jobs_terms_frozen() RETURNS trigger AS $$
      BEGIN
        IF OLD.reported_at IS NOT NULL AND NEW.fee_terms_json IS DISTINCT FROM OLD.fee_terms_json THEN
          RAISE EXCEPTION 'referral_jobs.fee_terms_json is fixed at the first report'
            USING ERRCODE = '0A000';
        END IF;
        RETURN NEW;
      END;
      $$ LANGUAGE plpgsql
    `);
    await queryRunner.query(`
      CREATE TRIGGER referral_jobs_terms_frozen
      BEFORE UPDATE ON referral_jobs
      FOR EACH ROW EXECUTE FUNCTION referral_jobs_terms_frozen()
    `);

    await queryRunner.query(`
      CREATE TABLE referral_commission_entries (
        id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
        job_id uuid NOT NULL REFERENCES referral_jobs (id),
        kind text NOT NULL,
        cause text NOT NULL,
        amount_minor bigint NOT NULL CHECK (amount_minor > 0),
        currency char(3) NOT NULL,
        fee_schedule_id uuid,
        created_at timestamptz NOT NULL DEFAULT now(),
        CONSTRAINT referral_commission_entries_kind_check CHECK (kind IN (${list(COMMISSION_ENTRY_KINDS)})),
        CONSTRAINT referral_commission_entries_cause_check CHECK (cause IN (${list(COMMISSION_ENTRY_CAUSES)}))
      )
    `);
    await queryRunner.query(
      `CREATE INDEX referral_commission_entries_job ON referral_commission_entries (job_id, created_at)`,
    );

    for (const statement of APPEND_ONLY.flatMap(appendOnlyStatements)) {
      // oxlint-disable-next-line no-await-in-loop -- DDL, one statement at a time.
      await queryRunner.query(statement);
    }
  }

  async down(queryRunner: QueryRunner): Promise<void> {
    for (const statement of APPEND_ONLY.flatMap((table) => [
      `DROP TRIGGER IF EXISTS ${table}_no_truncate ON ${table}`,
      `DROP TRIGGER IF EXISTS ${table}_no_change ON ${table}`,
    ])) {
      // oxlint-disable-next-line no-await-in-loop -- DDL, one statement at a time.
      await queryRunner.query(statement);
    }
    await queryRunner.query(`DROP TABLE IF EXISTS referral_commission_entries`);
    await queryRunner.query(`DROP TRIGGER IF EXISTS referral_jobs_terms_frozen ON referral_jobs`);
    await queryRunner.query(`DROP TABLE IF EXISTS referral_jobs`);
    await queryRunner.query(`DROP FUNCTION IF EXISTS referral_jobs_terms_frozen()`);
    await queryRunner.query(`DROP TABLE IF EXISTS certification_audits`);
    await queryRunner.query(`DROP TABLE IF EXISTS certifications`);
    await queryRunner.query(`DROP TABLE IF EXISTS certified_programs`);
    for (const table of APPEND_ONLY) {
      // oxlint-disable-next-line no-await-in-loop -- DDL, one statement at a time.
      await queryRunner.query(`DROP FUNCTION IF EXISTS ${table}_append_only()`);
    }
  }
}

/** The function and two triggers that make one table append-only (the ledger rule). */
function appendOnlyStatements(table: string): string[] {
  return [
    `CREATE FUNCTION ${table}_append_only() RETURNS trigger AS $$
     BEGIN
       RAISE EXCEPTION '${table} is append-only' USING ERRCODE = '0A000';
     END;
     $$ LANGUAGE plpgsql`,
    `CREATE TRIGGER ${table}_no_change BEFORE UPDATE OR DELETE ON ${table}
     FOR EACH ROW EXECUTE FUNCTION ${table}_append_only()`,
    `CREATE TRIGGER ${table}_no_truncate BEFORE TRUNCATE ON ${table}
     FOR EACH STATEMENT EXECUTE FUNCTION ${table}_append_only()`,
  ];
}
