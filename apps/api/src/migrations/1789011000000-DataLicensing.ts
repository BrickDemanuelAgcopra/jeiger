/**
 * Data licensing — P106d · TASK-106d (`MON-3`; feature map §39 "Data
 * licensing"; ADR-165).
 *
 * ## What one row is
 *
 * | table | what one row is |
 * |---|---|
 * | `datasets` | one catalogue entry: a source, the columns it selects, its `k` |
 * | `data_licensing_consents` | one person's answer to "may my activity be counted in licensed datasets?" |
 * | `data_licences` | one business's request for a dataset, the terms offered and what became of them |
 * | `data_releases` | one delivered table: an export's one release or a feed's release for one period (append-only) |
 * | `data_release_downloads` | one download of a release by one of the licensee's people (the access audit) |
 *
 * ## What the database holds
 *
 * 1. **A dataset's columns are never identifiers.** The service refuses them
 *    through the contracts rule; the CHECK holds the floor of it — no `id`,
 *    no `*_id` — so a hand-written row cannot either.
 * 2. **One open licence per business and dataset** (a partial unique index
 *    over `requested`, `offered`, `active`).
 * 3. **Agreed terms never change** (`data_licences_terms_guard`): once a
 *    licence is `active`, `expired` or `terminated`, its delivery, cadence,
 *    dates, price and terms are what the licensee accepted. An `active`
 *    licence has all of them.
 * 4. **A release is made once per licence and period** (`UNIQUE (licence_id,
 *    period)`), and is append-only: what was delivered is evidence.
 * 5. **A download is append-only** except that erasure may forget who made it
 *    (`user_id` → `NULL`, nothing else).
 *
 * ## No foreign keys across modules
 *
 * `business_id`, `user_id` and the `*_by` accounts are other modules' rows —
 * the P43 position. Inside the module every reference is a foreign key.
 */

import {
  DATA_FEED_CADENCES,
  DATA_LICENCE_AGREED_STATUSES,
  DATA_LICENCE_DELIVERIES,
  DATA_LICENCE_OPEN_STATUSES,
  DATA_LICENCE_STATUSES,
  DATA_LICENSING_CONSENT_BASES,
  DATA_LICENSING_K_CEILING,
  DATA_LICENSING_K_FLOOR,
  DATA_RELEASE_FORMATS,
  DATASET_STATUSES,
} from '@jeiger/contracts';
import type { MigrationInterface, QueryRunner } from 'typeorm';

/** `'a', 'b'` — written from the catalogue, never by hand. */
const list = (values: readonly string[]): string => values.map((value) => `'${value}'`).join(', ');

export class DataLicensing1789011000000 implements MigrationInterface {
  name = 'DataLicensing1789011000000';

  async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`
      CREATE TABLE datasets (
        id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
        key text NOT NULL,
        title text NOT NULL,
        description text NOT NULL,
        source text NOT NULL,
        dimensions text[] NOT NULL,
        measures text[] NOT NULL DEFAULT '{}'::text[],
        k integer NOT NULL,
        status text NOT NULL DEFAULT 'draft',
        created_by uuid,
        published_at timestamptz,
        retired_at timestamptz,
        created_at timestamptz NOT NULL DEFAULT now(),
        updated_at timestamptz NOT NULL DEFAULT now(),
        CONSTRAINT datasets_key_unique UNIQUE (key),
        CONSTRAINT datasets_status_check CHECK (status IN (${list(DATASET_STATUSES)})),
        CONSTRAINT datasets_k_check
          CHECK (k BETWEEN ${DATA_LICENSING_K_FLOOR} AND ${DATA_LICENSING_K_CEILING}),
        CONSTRAINT datasets_dimensions_check CHECK (cardinality(dimensions) > 0),
        -- The floor of the identifier rule: no id column, whatever wrote the row.
        CONSTRAINT datasets_no_identifier_check CHECK (
          array_to_string(dimensions || measures, ',') !~ '(^|[,_])id($|[,_])'
        ),
        CONSTRAINT datasets_published_check
          CHECK ((status = 'draft') = (published_at IS NULL) OR status = 'retired'),
        CONSTRAINT datasets_retired_check CHECK ((status = 'retired') = (retired_at IS NOT NULL))
      )
    `);
    await queryRunner.query(`CREATE INDEX datasets_created ON datasets (created_at DESC, id DESC)`);

    await queryRunner.query(`
      CREATE TABLE data_licensing_consents (
        user_id uuid PRIMARY KEY,
        granted boolean NOT NULL,
        decided_at timestamptz NOT NULL DEFAULT now()
      )
    `);

    await queryRunner.query(`
      CREATE TABLE data_licences (
        id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
        dataset_id uuid NOT NULL REFERENCES datasets (id),
        business_id uuid NOT NULL,
        status text NOT NULL DEFAULT 'requested',
        purpose text NOT NULL,
        delivery text NOT NULL,
        cadence text,
        starts_at timestamptz,
        ends_at timestamptz,
        price_minor bigint,
        currency char(3),
        terms text,
        decision_note text,
        requested_by uuid,
        offered_by uuid,
        accepted_by uuid,
        decided_by uuid,
        requested_at timestamptz NOT NULL DEFAULT now(),
        offered_at timestamptz,
        accepted_at timestamptz,
        ended_at timestamptz,
        updated_at timestamptz NOT NULL DEFAULT now(),
        CONSTRAINT data_licences_status_check CHECK (status IN (${list(DATA_LICENCE_STATUSES)})),
        CONSTRAINT data_licences_delivery_check
          CHECK (delivery IN (${list(DATA_LICENCE_DELIVERIES)})),
        CONSTRAINT data_licences_cadence_check CHECK (cadence IN (${list(DATA_FEED_CADENCES)})),
        CONSTRAINT data_licences_feed_cadence_check
          CHECK ((delivery = 'feed') = (cadence IS NOT NULL)),
        CONSTRAINT data_licences_dates_check CHECK (ends_at > starts_at),
        CONSTRAINT data_licences_price_check CHECK (price_minor >= 0),
        -- Everything after a request has its terms on the table.
        CONSTRAINT data_licences_offered_check CHECK (
          status IN ('requested', 'withdrawn', 'declined')
          OR (starts_at IS NOT NULL AND ends_at IS NOT NULL AND price_minor IS NOT NULL
              AND currency IS NOT NULL AND terms IS NOT NULL AND offered_at IS NOT NULL)
        ),
        CONSTRAINT data_licences_accepted_check
          CHECK ((status IN (${list(DATA_LICENCE_AGREED_STATUSES)})) = (accepted_at IS NOT NULL)),
        CONSTRAINT data_licences_ended_check
          CHECK ((status IN ('declined', 'withdrawn', 'expired', 'terminated')) = (ended_at IS NOT NULL))
      )
    `);
    await queryRunner.query(`
      CREATE UNIQUE INDEX data_licences_one_open
        ON data_licences (business_id, dataset_id)
        WHERE status IN (${list(DATA_LICENCE_OPEN_STATUSES)})
    `);
    await queryRunner.query(
      `CREATE INDEX data_licences_business ON data_licences (business_id, requested_at DESC, id DESC)`,
    );
    await queryRunner.query(
      `CREATE INDEX data_licences_requested ON data_licences (requested_at DESC, id DESC)`,
    );
    await queryRunner.query(`
      CREATE FUNCTION data_licences_terms_guard() RETURNS trigger AS $$
      BEGIN
        IF OLD.status IN (${list(DATA_LICENCE_AGREED_STATUSES)})
           AND (NEW.delivery IS DISTINCT FROM OLD.delivery
             OR NEW.cadence IS DISTINCT FROM OLD.cadence
             OR NEW.starts_at IS DISTINCT FROM OLD.starts_at
             OR NEW.ends_at IS DISTINCT FROM OLD.ends_at
             OR NEW.price_minor IS DISTINCT FROM OLD.price_minor
             OR NEW.currency IS DISTINCT FROM OLD.currency
             OR NEW.terms IS DISTINCT FROM OLD.terms
             OR NEW.dataset_id IS DISTINCT FROM OLD.dataset_id
             OR NEW.business_id IS DISTINCT FROM OLD.business_id) THEN
          RAISE EXCEPTION 'data_licences: agreed terms never change' USING ERRCODE = '0A000';
        END IF;
        RETURN NEW;
      END;
      $$ LANGUAGE plpgsql
    `);
    await queryRunner.query(`
      CREATE TRIGGER data_licences_terms_guard
      BEFORE UPDATE ON data_licences
      FOR EACH ROW EXECUTE FUNCTION data_licences_terms_guard()
    `);

    await queryRunner.query(`
      CREATE TABLE data_releases (
        id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
        licence_id uuid NOT NULL REFERENCES data_licences (id),
        dataset_id uuid NOT NULL REFERENCES datasets (id),
        period text NOT NULL,
        k integer NOT NULL,
        basis text NOT NULL,
        columns_json jsonb NOT NULL,
        rows_json jsonb NOT NULL,
        row_count integer NOT NULL,
        suppressed_cells integer NOT NULL,
        checksum char(64) NOT NULL,
        created_by uuid,
        created_at timestamptz NOT NULL DEFAULT now(),
        CONSTRAINT data_releases_once UNIQUE (licence_id, period),
        CONSTRAINT data_releases_basis_check CHECK (basis IN (${list(DATA_LICENSING_CONSENT_BASES)})),
        CONSTRAINT data_releases_k_check CHECK (k >= ${DATA_LICENSING_K_FLOOR}),
        CONSTRAINT data_releases_counts_check CHECK (row_count >= 0 AND suppressed_cells >= 0),
        CONSTRAINT data_releases_rows_check
          CHECK (jsonb_typeof(rows_json) = 'array' AND jsonb_array_length(rows_json) = row_count)
      )
    `);
    await queryRunner.query(
      `CREATE INDEX data_releases_licence ON data_releases (licence_id, created_at DESC, id DESC)`,
    );
    for (const statement of appendOnlyStatements('data_releases')) {
      // oxlint-disable-next-line no-await-in-loop -- DDL, one statement at a time.
      await queryRunner.query(statement);
    }

    await queryRunner.query(`
      CREATE TABLE data_release_downloads (
        id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
        release_id uuid NOT NULL REFERENCES data_releases (id),
        licence_id uuid NOT NULL REFERENCES data_licences (id),
        user_id uuid,
        format text NOT NULL,
        downloaded_at timestamptz NOT NULL DEFAULT now(),
        CONSTRAINT data_release_downloads_format_check
          CHECK (format IN (${list(DATA_RELEASE_FORMATS)}))
      )
    `);
    await queryRunner.query(
      `CREATE INDEX data_release_downloads_licence
         ON data_release_downloads (licence_id, downloaded_at DESC, id DESC)`,
    );
    await queryRunner.query(
      `CREATE INDEX data_release_downloads_user ON data_release_downloads (user_id)`,
    );
    await queryRunner.query(`
      CREATE FUNCTION data_release_downloads_guard() RETURNS trigger AS $$
      BEGIN
        IF TG_OP = 'UPDATE'
           AND NEW.user_id IS NULL
           AND NEW.id = OLD.id
           AND NEW.release_id = OLD.release_id
           AND NEW.licence_id = OLD.licence_id
           AND NEW.format = OLD.format
           AND NEW.downloaded_at = OLD.downloaded_at THEN
          RETURN NEW;
        END IF;
        RAISE EXCEPTION 'data_release_downloads is append-only; erasure may only forget the account'
          USING ERRCODE = '0A000';
      END;
      $$ LANGUAGE plpgsql
    `);
    await queryRunner.query(`
      CREATE TRIGGER data_release_downloads_guard
      BEFORE UPDATE OR DELETE ON data_release_downloads
      FOR EACH ROW EXECUTE FUNCTION data_release_downloads_guard()
    `);
    await queryRunner.query(`
      CREATE TRIGGER data_release_downloads_no_truncate
      BEFORE TRUNCATE ON data_release_downloads
      FOR EACH STATEMENT EXECUTE FUNCTION data_release_downloads_guard()
    `);
  }

  async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(
      `DROP TRIGGER IF EXISTS data_release_downloads_no_truncate ON data_release_downloads`,
    );
    await queryRunner.query(
      `DROP TRIGGER IF EXISTS data_release_downloads_guard ON data_release_downloads`,
    );
    await queryRunner.query(`DROP TABLE IF EXISTS data_release_downloads`);
    await queryRunner.query(`DROP FUNCTION IF EXISTS data_release_downloads_guard()`);
    await queryRunner.query(`DROP TRIGGER IF EXISTS data_releases_no_truncate ON data_releases`);
    await queryRunner.query(`DROP TRIGGER IF EXISTS data_releases_no_change ON data_releases`);
    await queryRunner.query(`DROP TABLE IF EXISTS data_releases`);
    await queryRunner.query(`DROP FUNCTION IF EXISTS data_releases_append_only()`);
    await queryRunner.query(`DROP TRIGGER IF EXISTS data_licences_terms_guard ON data_licences`);
    await queryRunner.query(`DROP TABLE IF EXISTS data_licences`);
    await queryRunner.query(`DROP FUNCTION IF EXISTS data_licences_terms_guard()`);
    await queryRunner.query(`DROP TABLE IF EXISTS data_licensing_consents`);
    await queryRunner.query(`DROP TABLE IF EXISTS datasets`);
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
