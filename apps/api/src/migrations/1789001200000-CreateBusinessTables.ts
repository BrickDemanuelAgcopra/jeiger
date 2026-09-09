/**
 * Business listings and everything that decides one — `BIZ-1`, `BIZ-2`,
 * `BIZ-4`, `BIZ-7`, `VER-2` (P19 · TASK-019).
 *
 * Nine tables. `businesses` is PDD §5.2's row; the other eight exist because
 * feature map §7 and §8 give the same listing a hours engine, an approval
 * queue, a report queue and a verification workflow, and each of those is a row
 * with a state rather than a field on the listing.
 *
 * Ten properties the database establishes, each because the application could
 * not be trusted to on its own:
 *
 * 1. **A slug is unique across the platform.** A listing's URL must survive a
 *    re-filing, and `/businesses/:idOrSlug` has to resolve without knowing
 *    where the caller is.
 *
 * 2. **Exactly one primary category.** A partial unique index on
 *    `(business_id) WHERE is_primary`, because `request.categoryIds` — and
 *    therefore PDD §6 step 3 — is read from this table, and "which category is
 *    this business really" must not depend on which service wrote last.
 *
 * 3. **A venue-capable listing states a capacity.** `CHECK (NOT venue_capable
 *    OR venue_capacity IS NOT NULL)`. `BIZ-4` puts capacity beside the flag,
 *    and a venue search filtering on `minCapacity` would silently drop every
 *    row that left it null.
 *
 * 4. **A closed date carries no intervals**, on both the business's own special
 *    hours and a holiday template's rows. "Closed on the 25th" and "open 10–14
 *    on the 25th" are two decisions.
 *
 * 5. **A permanent closure has no end date, and no closure ends before it
 *    starts.** Two CHECKs, mirroring `HoursClosureSchema`'s two refinements —
 *    the engine reads these rows without re-validating them.
 *
 * 6. **A decision and its timestamp cannot disagree.** On submissions,
 *    verifications and closures: a row that has been decided carries a
 *    `decided_at` and a row awaiting a decision does not. Half-written
 *    decisions are how a queue acquires items nobody can explain. The
 *    verification's form is stated as `pending ⟺ no decision` rather than as a
 *    list of terminal statuses, because `expired` is reached from `approved` by
 *    a sweep and **keeps** the decision that granted it.
 *
 * 7. **`business_id` is null exactly on an `add` submission.** A claim with no
 *    listing is a row nothing can act on; an `add` with one is a claim that
 *    called itself something else. The column gains a value on approval, which
 *    is what makes "which listing did this create" answerable.
 *
 * 8. **The pin is GIST-indexed.** The venue search is `ST_DWithin` over a
 *    `::geography` cast, and without the index it is a sequential scan of every
 *    business on the platform.
 *
 * 9. **A location merged away nulls the reference**, never cascades — `GEO-1`
 *    lets an administrator delete a `locations` row, and a city being cleaned up
 *    must not delete the businesses in it. The same rule `profiles` already has.
 *
 * 10. **Every closed vocabulary is a CHECK written from the contracts
 *     constants**, so the table and `@jeiger/contracts` cannot drift — the
 *     arrangement `media`, `profile_fields` and `user_badges` already have.
 *
 * **Nothing is seeded.** There is no business until somebody submits one, no
 * holiday template until an administrator writes one, and no highlight
 * vocabulary at all — `business.highlight_keys` ships empty, deliberately (see
 * `@jeiger/contracts`' `config-keys.ts`).
 *
 * `owner_user_id` references `users` with `ON DELETE SET NULL`, which is the
 * database half of the erasure decision recorded in ADR-026: erasure unclaims a
 * listing rather than deleting it, because a directory entry is not the erased
 * person's personal data. `BusinessDataRightsContributor` does the rest.
 */

import type { MigrationInterface, QueryRunner } from 'typeorm';

import {
  BUSINESS_REPORT_KINDS,
  BUSINESS_REPORT_STATUSES,
  BUSINESS_STATUSES,
  BUSINESS_SUBMISSION_KINDS,
  CLOSURE_KINDS,
  CLOSURE_REQUEST_STATUSES,
  REBRAND_OUTCOMES,
  SUBMISSION_STATUSES,
  TAXONOMY_STATUSES,
  VERIFICATION_KINDS,
  VERIFICATION_STATUSES,
  VERIFICATION_SUBJECT_TYPES,
} from '@jeiger/contracts';

/** `'draft', 'pending', …` — written from the catalogue, never by hand. */
const list = (values: readonly string[]): string => values.map((value) => `'${value}'`).join(', ');

export class CreateBusinessTables1789001200000 implements MigrationInterface {
  name = 'CreateBusinessTables1789001200000';

  async up(queryRunner: QueryRunner): Promise<void> {
    /* ------------------------------------------------------------ businesses */

    await queryRunner.query(`
      CREATE TABLE businesses (
        id                      uuid        PRIMARY KEY DEFAULT gen_random_uuid(),
        slug                    text        NOT NULL,
        name                    text        NOT NULL,
        description             text,
        specialties             text[]      NOT NULL DEFAULT '{}'::text[],
        history                 text,
        meet_the_owner_json     jsonb,
        address_json            jsonb,
        geom                    geometry(Point, 4326),
        location_id             uuid,
        phone_e164              text,
        website                 text,
        email                   text,
        price_level             smallint,
        years_in_business       integer,
        highlights              text[]      NOT NULL DEFAULT '{}'::text[],
        hours_json              jsonb       NOT NULL DEFAULT '{}'::jsonb,
        timezone                text,
        holiday_template_id     uuid,
        venue_capable           boolean     NOT NULL DEFAULT false,
        venue_capacity          integer,
        venue_pricing_json      jsonb,
        venue_availability_json jsonb,
        status                  text        NOT NULL DEFAULT 'draft',
        owner_user_id           uuid,
        claimed_at              timestamptz,
        verified_at             timestamptz,
        license_verified_at     timestamptz,
        created_at              timestamptz NOT NULL DEFAULT now(),
        updated_at              timestamptz NOT NULL DEFAULT now(),
        -- Property 1.
        CONSTRAINT businesses_slug_key UNIQUE (slug),
        -- Property 10.
        CONSTRAINT businesses_status_check CHECK (status IN (${list(BUSINESS_STATUSES)})),
        CONSTRAINT businesses_price_level_check
          CHECK (price_level IS NULL OR price_level BETWEEN 1 AND 4),
        CONSTRAINT businesses_years_check
          CHECK (years_in_business IS NULL OR years_in_business BETWEEN 0 AND 500),
        -- Property 3.
        CONSTRAINT businesses_venue_capacity_check
          CHECK (NOT venue_capable OR venue_capacity IS NOT NULL),
        CONSTRAINT businesses_venue_capacity_positive_check
          CHECK (venue_capacity IS NULL OR venue_capacity > 0),
        -- Property 9.
        CONSTRAINT businesses_location_fkey FOREIGN KEY (location_id)
          REFERENCES locations (id) ON DELETE SET NULL,
        -- The erasure decision, in the schema. See the header and ADR-026.
        CONSTRAINT businesses_owner_fkey FOREIGN KEY (owner_user_id)
          REFERENCES users (id) ON DELETE SET NULL
      )
    `);

    // Property 8. `ST_DWithin` over `geography` is the venue radius search; the
    // partial predicate keeps every listing that never dropped a pin out of it.
    await queryRunner.query(
      `CREATE INDEX businesses_geom_idx ON businesses USING GIST (geom) WHERE geom IS NOT NULL`,
    );
    // The dashboard read: everything one account owns.
    await queryRunner.query(
      `CREATE INDEX businesses_owner_idx ON businesses (owner_user_id) WHERE owner_user_id IS NOT NULL`,
    );
    // The §40 console read: one queue, oldest first.
    await queryRunner.query(
      `CREATE INDEX businesses_status_created_idx ON businesses (status, created_at)`,
    );
    // "Every business in this city" — P21's reindex on a geo change.
    await queryRunner.query(
      `CREATE INDEX businesses_location_idx ON businesses (location_id) WHERE location_id IS NOT NULL`,
    );
    // The venue search's own filter, before distance narrows anything.
    await queryRunner.query(
      `CREATE INDEX businesses_venue_idx ON businesses (status, venue_capacity) WHERE venue_capable`,
    );
    // `GET /businesses/venues?q=` and the duplicate-detection candidate query:
    // a case-insensitive prefix and substring match on the name.
    await queryRunner.query(`CREATE EXTENSION IF NOT EXISTS pg_trgm`);
    await queryRunner.query(
      `CREATE INDEX businesses_name_trgm_idx ON businesses USING GIN (name gin_trgm_ops)`,
    );

    await queryRunner.query(
      `COMMENT ON COLUMN businesses.hours_json IS 'BIZ-1 regular weekly hours. Dated overrides are business_special_hours; closures are business_closures.'`,
    );
    await queryRunner.query(
      `COMMENT ON COLUMN businesses.owner_user_id IS 'Null when unclaimed, and null again after AUTH-6 erasure: erasure unclaims a listing rather than deleting it (ADR-026).'`,
    );
    await queryRunner.query(
      `COMMENT ON COLUMN businesses.email IS 'The listing''s published contact address, not an account identifier — which is why it is not a PiiCipher column.'`,
    );

    /* --------------------------------------------------- business_categories */

    await queryRunner.query(`
      CREATE TABLE business_categories (
        business_id uuid        NOT NULL,
        category_id uuid        NOT NULL,
        is_primary  boolean     NOT NULL DEFAULT false,
        created_at  timestamptz NOT NULL DEFAULT now(),
        CONSTRAINT business_categories_pkey PRIMARY KEY (business_id, category_id),
        CONSTRAINT business_categories_business_fkey FOREIGN KEY (business_id)
          REFERENCES businesses (id) ON DELETE CASCADE,
        CONSTRAINT business_categories_category_fkey FOREIGN KEY (category_id)
          REFERENCES categories (id) ON DELETE CASCADE
      )
    `);

    // Property 2. The whole reason `is_primary` can be relied on.
    await queryRunner.query(`
      CREATE UNIQUE INDEX business_categories_primary_idx
        ON business_categories (business_id) WHERE is_primary
    `);
    await queryRunner.query(
      `CREATE INDEX business_categories_category_idx ON business_categories (category_id)`,
    );

    /* ---------------------------------------------- business_attribute_values */

    await queryRunner.query(`
      CREATE TABLE business_attribute_values (
        business_id  uuid        NOT NULL,
        attribute_id uuid        NOT NULL,
        value_json   jsonb       NOT NULL,
        updated_at   timestamptz NOT NULL DEFAULT now(),
        CONSTRAINT business_attribute_values_pkey PRIMARY KEY (business_id, attribute_id),
        CONSTRAINT business_attribute_values_business_fkey FOREIGN KEY (business_id)
          REFERENCES businesses (id) ON DELETE CASCADE,
        CONSTRAINT business_attribute_values_attribute_fkey FOREIGN KEY (attribute_id)
          REFERENCES attributes (id) ON DELETE CASCADE
      )
    `);
    await queryRunner.query(
      `CREATE INDEX business_attribute_values_attribute_idx ON business_attribute_values (attribute_id)`,
    );
    await queryRunner.query(
      `COMMENT ON COLUMN business_attribute_values.value_json IS 'Shaped by the attribute''s TAX-3 type. Validated against the catalogue on write, as profile_field_values is.'`,
    );

    /* ------------------------------------------------------ holiday_templates */

    await queryRunner.query(`
      CREATE TABLE holiday_templates (
        id         uuid        PRIMARY KEY DEFAULT gen_random_uuid(),
        key        text        NOT NULL,
        name       text        NOT NULL,
        country    text,
        status     text        NOT NULL DEFAULT 'active',
        created_at timestamptz NOT NULL DEFAULT now(),
        updated_at timestamptz NOT NULL DEFAULT now(),
        CONSTRAINT holiday_templates_key_key UNIQUE (key),
        CONSTRAINT holiday_templates_status_check CHECK (status IN (${list(TAXONOMY_STATUSES)})),
        CONSTRAINT holiday_templates_country_check
          CHECK (country IS NULL OR country ~ '^[A-Z]{2}$')
      )
    `);

    await queryRunner.query(`
      CREATE TABLE holiday_template_dates (
        template_id    uuid    NOT NULL,
        date           date    NOT NULL,
        closed         boolean NOT NULL DEFAULT true,
        intervals_json jsonb   NOT NULL DEFAULT '[]'::jsonb,
        label          text,
        CONSTRAINT holiday_template_dates_pkey PRIMARY KEY (template_id, date),
        CONSTRAINT holiday_template_dates_template_fkey FOREIGN KEY (template_id)
          REFERENCES holiday_templates (id) ON DELETE CASCADE,
        -- Property 4.
        CONSTRAINT holiday_template_dates_closed_check
          CHECK (NOT closed OR jsonb_array_length(intervals_json) = 0)
      )
    `);
    await queryRunner.query(
      `CREATE INDEX holiday_template_dates_date_idx ON holiday_template_dates (date)`,
    );

    // Declared after `holiday_templates` exists. `SET NULL` rather than
    // `RESTRICT`: a template an administrator removes must not make every
    // listing that adopted it unwritable.
    await queryRunner.query(`
      ALTER TABLE businesses
        ADD CONSTRAINT businesses_holiday_template_fkey FOREIGN KEY (holiday_template_id)
          REFERENCES holiday_templates (id) ON DELETE SET NULL
    `);

    /* -------------------------------------------------- business_special_hours */

    await queryRunner.query(`
      CREATE TABLE business_special_hours (
        business_id    uuid        NOT NULL,
        date           date        NOT NULL,
        closed         boolean     NOT NULL DEFAULT false,
        intervals_json jsonb       NOT NULL DEFAULT '[]'::jsonb,
        label          text,
        created_at     timestamptz NOT NULL DEFAULT now(),
        updated_at     timestamptz NOT NULL DEFAULT now(),
        CONSTRAINT business_special_hours_pkey PRIMARY KEY (business_id, date),
        CONSTRAINT business_special_hours_business_fkey FOREIGN KEY (business_id)
          REFERENCES businesses (id) ON DELETE CASCADE,
        -- Property 4.
        CONSTRAINT business_special_hours_closed_check
          CHECK (NOT closed OR jsonb_array_length(intervals_json) = 0)
      )
    `);

    /* ------------------------------------------------------ business_closures */

    await queryRunner.query(`
      CREATE TABLE business_closures (
        id           uuid        PRIMARY KEY DEFAULT gen_random_uuid(),
        business_id  uuid        NOT NULL,
        kind         text        NOT NULL,
        starts_on    date        NOT NULL,
        ends_on      date,
        reason       text,
        status       text        NOT NULL DEFAULT 'requested',
        requested_by uuid,
        decided_by   uuid,
        decided_at   timestamptz,
        created_at   timestamptz NOT NULL DEFAULT now(),
        updated_at   timestamptz NOT NULL DEFAULT now(),
        CONSTRAINT business_closures_business_fkey FOREIGN KEY (business_id)
          REFERENCES businesses (id) ON DELETE CASCADE,
        CONSTRAINT business_closures_kind_check CHECK (kind IN (${list(CLOSURE_KINDS)})),
        CONSTRAINT business_closures_status_check
          CHECK (status IN (${list(CLOSURE_REQUEST_STATUSES)})),
        -- Property 5.
        CONSTRAINT business_closures_permanent_check
          CHECK (kind <> 'permanent' OR ends_on IS NULL),
        CONSTRAINT business_closures_range_check
          CHECK (ends_on IS NULL OR ends_on >= starts_on),
        -- Property 6.
        CONSTRAINT business_closures_decision_check
          CHECK ((status = 'requested') = (decided_at IS NULL))
      )
    `);
    await queryRunner.query(
      `CREATE INDEX business_closures_business_status_idx ON business_closures (business_id, status)`,
    );
    await queryRunner.query(
      `CREATE INDEX business_closures_status_created_idx ON business_closures (status, created_at)`,
    );

    /* --------------------------------------------------- business_submissions */

    await queryRunner.query(`
      CREATE TABLE business_submissions (
        id                uuid        PRIMARY KEY DEFAULT gen_random_uuid(),
        kind              text        NOT NULL,
        business_id       uuid,
        submitted_by      uuid,
        status            text        NOT NULL DEFAULT 'pending',
        payload_json      jsonb       NOT NULL,
        duplicate_of_id   uuid,
        duplicate_score   double precision,
        outcome           text,
        decision_note     text,
        decided_by        uuid,
        decided_at        timestamptz,
        contact_email     text,
        verify_token_hash text,
        verify_expires_at timestamptz,
        email_verified_at timestamptz,
        created_at        timestamptz NOT NULL DEFAULT now(),
        updated_at        timestamptz NOT NULL DEFAULT now(),
        CONSTRAINT business_submissions_business_fkey FOREIGN KEY (business_id)
          REFERENCES businesses (id) ON DELETE CASCADE,
        CONSTRAINT business_submissions_duplicate_fkey FOREIGN KEY (duplicate_of_id)
          REFERENCES businesses (id) ON DELETE SET NULL,
        CONSTRAINT business_submissions_submitter_fkey FOREIGN KEY (submitted_by)
          REFERENCES users (id) ON DELETE SET NULL,
        CONSTRAINT business_submissions_kind_check
          CHECK (kind IN (${list(BUSINESS_SUBMISSION_KINDS)})),
        CONSTRAINT business_submissions_status_check
          CHECK (status IN (${list(SUBMISSION_STATUSES)})),
        CONSTRAINT business_submissions_outcome_check
          CHECK (outcome IS NULL OR outcome IN (${list(REBRAND_OUTCOMES)})),
        -- Property 7. An add submission names no listing until approval creates one.
        CONSTRAINT business_submissions_subject_check
          CHECK ((kind = 'add') OR business_id IS NOT NULL),
        -- Property 6.
        CONSTRAINT business_submissions_decision_check
          CHECK ((status IN ('approved', 'rejected')) = (decided_at IS NOT NULL))
      )
    `);
    await queryRunner.query(`
      CREATE INDEX business_submissions_status_created_idx
        ON business_submissions (status, kind, created_at)
    `);
    await queryRunner.query(
      `CREATE INDEX business_submissions_submitter_idx ON business_submissions (submitted_by) WHERE submitted_by IS NOT NULL`,
    );
    await queryRunner.query(
      `CREATE INDEX business_submissions_business_idx ON business_submissions (business_id) WHERE business_id IS NOT NULL`,
    );
    // The redemption lookup. Unique, so one token can never name two rows.
    await queryRunner.query(`
      CREATE UNIQUE INDEX business_submissions_verify_token_idx
        ON business_submissions (verify_token_hash) WHERE verify_token_hash IS NOT NULL
    `);
    await queryRunner.query(
      `COMMENT ON COLUMN business_submissions.verify_token_hash IS 'SHA-256 of the single-use link, cleared on redemption. A dump must not contain a working token.'`,
    );

    /* ------------------------------------------------------- business_reports */

    await queryRunner.query(`
      CREATE TABLE business_reports (
        id               uuid        PRIMARY KEY DEFAULT gen_random_uuid(),
        business_id      uuid        NOT NULL,
        kind             text        NOT NULL,
        reporter_user_id uuid,
        status           text        NOT NULL DEFAULT 'open',
        payload_json     jsonb       NOT NULL,
        resolution       text,
        case_id          uuid,
        decided_by       uuid,
        decided_at       timestamptz,
        created_at       timestamptz NOT NULL DEFAULT now(),
        updated_at       timestamptz NOT NULL DEFAULT now(),
        CONSTRAINT business_reports_business_fkey FOREIGN KEY (business_id)
          REFERENCES businesses (id) ON DELETE CASCADE,
        CONSTRAINT business_reports_reporter_fkey FOREIGN KEY (reporter_user_id)
          REFERENCES users (id) ON DELETE SET NULL,
        CONSTRAINT business_reports_kind_check CHECK (kind IN (${list(BUSINESS_REPORT_KINDS)})),
        CONSTRAINT business_reports_status_check
          CHECK (status IN (${list(BUSINESS_REPORT_STATUSES)})),
        -- Property 6.
        CONSTRAINT business_reports_decision_check
          CHECK ((status IN ('actioned', 'dismissed')) = (decided_at IS NOT NULL))
      )
    `);
    await queryRunner.query(
      `CREATE INDEX business_reports_status_created_idx ON business_reports (status, kind, created_at)`,
    );
    await queryRunner.query(
      `CREATE INDEX business_reports_business_idx ON business_reports (business_id)`,
    );
    await queryRunner.query(
      `CREATE INDEX business_reports_reporter_idx ON business_reports (reporter_user_id) WHERE reporter_user_id IS NOT NULL`,
    );
    await queryRunner.query(
      `COMMENT ON COLUMN business_reports.case_id IS 'The P25 Trust & Safety case opened from this report. No foreign key: the cases table does not exist yet.'`,
    );

    /* ---------------------------------------------------------- verifications */

    await queryRunner.query(`
      CREATE TABLE verifications (
        id                 uuid        PRIMARY KEY DEFAULT gen_random_uuid(),
        subject_type       text        NOT NULL,
        subject_id         uuid        NOT NULL,
        kind               text        NOT NULL,
        status             text        NOT NULL DEFAULT 'pending',
        document_media_ids uuid[]      NOT NULL DEFAULT '{}'::uuid[],
        reference          text,
        submitted_by       uuid,
        note               text,
        decided_by         uuid,
        decided_at         timestamptz,
        expires_at         timestamptz,
        created_at         timestamptz NOT NULL DEFAULT now(),
        updated_at         timestamptz NOT NULL DEFAULT now(),
        CONSTRAINT verifications_submitter_fkey FOREIGN KEY (submitted_by)
          REFERENCES users (id) ON DELETE SET NULL,
        CONSTRAINT verifications_subject_type_check
          CHECK (subject_type IN (${list(VERIFICATION_SUBJECT_TYPES)})),
        CONSTRAINT verifications_kind_check CHECK (kind IN (${list(VERIFICATION_KINDS)})),
        CONSTRAINT verifications_status_check CHECK (status IN (${list(VERIFICATION_STATUSES)})),
        /*
         * Property 6, written the other way round from the submission's.
         *
         * Pending is the only status with no decision behind it; approved,
         * rejected and expired all carry one. An expired licence keeps the
         * decided_at of the approval that granted it, because "who approved
         * this, and when" does not stop being true when the document lapses --
         * and the sweep that sets expired writes no new decision.
         */
        CONSTRAINT verifications_decision_check
          CHECK ((status = 'pending') = (decided_at IS NULL))
      )
    `);
    await queryRunner.query(
      `CREATE INDEX verifications_subject_idx ON verifications (subject_type, subject_id, kind)`,
    );
    await queryRunner.query(
      `CREATE INDEX verifications_status_created_idx ON verifications (status, created_at)`,
    );
    await queryRunner.query(
      `CREATE INDEX verifications_expires_idx ON verifications (expires_at) WHERE expires_at IS NOT NULL`,
    );
    await queryRunner.query(
      `COMMENT ON TABLE verifications IS 'VER-2 business, licence and organizer verification. VER-1 selfie and government ID are P70''s, through a third-party provider.'`,
    );
  }

  async down(queryRunner: QueryRunner): Promise<void> {
    // Newest first, and everything that references `businesses` before it.
    await queryRunner.query(`DROP TABLE IF EXISTS verifications`);
    await queryRunner.query(`DROP TABLE IF EXISTS business_reports`);
    await queryRunner.query(`DROP TABLE IF EXISTS business_submissions`);
    await queryRunner.query(`DROP TABLE IF EXISTS business_closures`);
    await queryRunner.query(`DROP TABLE IF EXISTS business_special_hours`);
    await queryRunner.query(
      `ALTER TABLE businesses DROP CONSTRAINT IF EXISTS businesses_holiday_template_fkey`,
    );
    await queryRunner.query(`DROP TABLE IF EXISTS holiday_template_dates`);
    await queryRunner.query(`DROP TABLE IF EXISTS holiday_templates`);
    await queryRunner.query(`DROP TABLE IF EXISTS business_attribute_values`);
    await queryRunner.query(`DROP TABLE IF EXISTS business_categories`);
    await queryRunner.query(`DROP TABLE IF EXISTS businesses`);

    // `pg_trgm` is deliberately not dropped. It is a database-wide extension
    // and a later migration may already depend on it; removing it on the way
    // down would break a schema this migration knows nothing about.
  }
}
