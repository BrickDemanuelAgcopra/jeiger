/**
 * The partner registry and affiliate attribution — P106c · TASK-106c (`MON-4`;
 * feature map §39 "Partnerships & affiliates"; ADR-164).
 *
 * ## What one row is
 *
 * | table | what one row is |
 * |---|---|
 * | `partners` | one partner `fee_schedule.partner_id` can name: an affiliate, a brand or an integration |
 * | `partner_contracts` | one agreement with a partner: its dates, cookie window and attribution model |
 * | `affiliate_links` | one tracking code, pointing at a product or a venue |
 * | `affiliate_clicks` | one followed link, and (once claimed) the account that followed it |
 * | `affiliate_conversions` | one purchase a claimed click covered, attributed or refused |
 * | `affiliate_commission_entries` | one accrual or reversal of a conversion's commission (append-only) |
 *
 * ## What the database holds
 *
 * 1. **One live partner per business and per account** (partial unique indexes
 *    over everything but `terminated`): a business is one affiliate, and
 *    re-registering one after termination is a new row.
 * 2. **One active contract per partner** (a partial unique index); the active
 *    one says when it was activated, an ended one when it ended.
 * 3. **A tracking code is unique and well-formed** — the alphabet is in the CHECK.
 * 4. **A click's window is fixed when it is taken** (`expires_at > clicked_at`),
 *    and an account appears on it only with the instant it claimed it.
 * 5. **A purchase is attributed once** — `UNIQUE (source, source_id)` across
 *    sources, replays and racing deliveries. A refused conversion names its
 *    reason, and only an attributed one can become `reversed`
 *    (`affiliate_conversions_guard`). Its fee terms are fixed when it is written.
 * 6. **One accrual and at most one reversal per conversion**
 *    (`UNIQUE (conversion_id, kind)`), append-only by trigger — the ledger rule.
 * 7. `fee_schedule` and `transactions` learn the `affiliate_commission` stream.
 *
 * ## No foreign keys across modules
 *
 * `business_id`, `user_id`, `target_id`, `product_id`, `source_id` and the
 * `*_by` accounts are other modules' rows — the P43 position. Inside the
 * module every reference is a foreign key.
 */

import type { MigrationInterface, QueryRunner } from 'typeorm';
import {
  AFFILIATE_ATTRIBUTION_MODELS,
  AFFILIATE_CLICK_INVALID_REASONS,
  AFFILIATE_CLICK_SURFACES,
  AFFILIATE_CODE_ALPHABET,
  AFFILIATE_CODE_LENGTH,
  AFFILIATE_CONVERSION_SOURCES,
  AFFILIATE_CONVERSION_STATES,
  AFFILIATE_COOKIE_WINDOW_MAX_DAYS,
  AFFILIATE_COOKIE_WINDOW_MIN_DAYS,
  AFFILIATE_ENTRY_KINDS,
  AFFILIATE_REFUSAL_REASONS,
  AFFILIATE_TARGET_KINDS,
  FEE_STREAMS,
  PARTNER_CONTRACT_STATES,
  PARTNER_KINDS,
  PARTNER_STATES,
} from '@jeiger/contracts';

/** `'a', 'b'` — written from the catalogue, never by hand. */
const list = (values: readonly string[]): string => values.map((value) => `'${value}'`).join(', ');

/** The catalogue before this migration, for `down`. */
const PRE_P106C_STREAMS = FEE_STREAMS.filter((stream) => stream !== 'affiliate_commission');

async function writeStreamChecks(
  queryRunner: QueryRunner,
  streams: readonly string[],
): Promise<void> {
  await queryRunner.query(`
    ALTER TABLE fee_schedule
      DROP CONSTRAINT fee_schedule_stream_check,
      ADD CONSTRAINT fee_schedule_stream_check CHECK (stream IN (${list(streams)}))
  `);
  await queryRunner.query(`
    ALTER TABLE transactions
      DROP CONSTRAINT transactions_stream_check,
      ADD CONSTRAINT transactions_stream_check
        CHECK (stream IS NULL OR stream IN (${list(streams)}))
  `);
}

export class Affiliates1789010900000 implements MigrationInterface {
  name = 'Affiliates1789010900000';

  async up(queryRunner: QueryRunner): Promise<void> {
    await writeStreamChecks(queryRunner, FEE_STREAMS);

    await queryRunner.query(`
      CREATE TABLE partners (
        id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
        kind text NOT NULL,
        name text NOT NULL CHECK (char_length(name) BETWEEN 1 AND 120),
        country char(2) NOT NULL,
        business_id uuid,
        user_id uuid,
        website text CHECK (website IS NULL OR (char_length(website) <= 500 AND website LIKE 'https://%')),
        notes text CHECK (notes IS NULL OR char_length(notes) <= 2000),
        state text NOT NULL DEFAULT 'pending',
        state_reason text CHECK (state_reason IS NULL OR char_length(state_reason) BETWEEN 1 AND 1000),
        created_by uuid,
        created_at timestamptz NOT NULL DEFAULT now(),
        updated_at timestamptz NOT NULL DEFAULT now(),
        CONSTRAINT partners_kind_check CHECK (kind IN (${list(PARTNER_KINDS)})),
        CONSTRAINT partners_state_check CHECK (state IN (${list(PARTNER_STATES)}))
      )
    `);
    await queryRunner.query(`
      CREATE UNIQUE INDEX partners_one_live_business ON partners (business_id)
      WHERE business_id IS NOT NULL AND state <> 'terminated'
    `);
    await queryRunner.query(`
      CREATE UNIQUE INDEX partners_one_live_user ON partners (user_id)
      WHERE user_id IS NOT NULL AND state <> 'terminated'
    `);
    await queryRunner.query(`CREATE INDEX partners_state ON partners (state, id DESC)`);

    await queryRunner.query(`
      CREATE TABLE partner_contracts (
        id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
        partner_id uuid NOT NULL REFERENCES partners (id),
        state text NOT NULL DEFAULT 'draft',
        starts_at timestamptz NOT NULL,
        ends_at timestamptz,
        cookie_window_days integer NOT NULL CHECK (cookie_window_days BETWEEN ${AFFILIATE_COOKIE_WINDOW_MIN_DAYS} AND ${AFFILIATE_COOKIE_WINDOW_MAX_DAYS}),
        attribution_model text NOT NULL,
        terms text CHECK (terms IS NULL OR char_length(terms) <= 4000),
        activated_at timestamptz,
        ended_at timestamptz,
        created_by uuid,
        created_at timestamptz NOT NULL DEFAULT now(),
        CONSTRAINT partner_contracts_state_check CHECK (state IN (${list(PARTNER_CONTRACT_STATES)})),
        CONSTRAINT partner_contracts_model_check
          CHECK (attribution_model IN (${list(AFFILIATE_ATTRIBUTION_MODELS)})),
        CONSTRAINT partner_contracts_dates CHECK (ends_at IS NULL OR ends_at > starts_at),
        CONSTRAINT partner_contracts_active_has_instant
          CHECK (state <> 'active' OR activated_at IS NOT NULL),
        CONSTRAINT partner_contracts_ended_has_instant CHECK (state <> 'ended' OR ended_at IS NOT NULL)
      )
    `);
    await queryRunner.query(`
      CREATE UNIQUE INDEX partner_contracts_one_active ON partner_contracts (partner_id)
      WHERE state = 'active'
    `);
    await queryRunner.query(
      `CREATE INDEX partner_contracts_partner ON partner_contracts (partner_id, created_at DESC)`,
    );

    await queryRunner.query(`
      CREATE TABLE affiliate_links (
        id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
        partner_id uuid NOT NULL REFERENCES partners (id),
        code text NOT NULL CHECK (code ~ '^[${AFFILIATE_CODE_ALPHABET}]{${AFFILIATE_CODE_LENGTH}}$'),
        target_kind text NOT NULL,
        target_id uuid NOT NULL,
        business_id uuid NOT NULL,
        label text CHECK (label IS NULL OR char_length(label) BETWEEN 1 AND 80),
        created_by uuid,
        created_at timestamptz NOT NULL DEFAULT now(),
        disabled_at timestamptz,
        CONSTRAINT affiliate_links_code_unique UNIQUE (code),
        CONSTRAINT affiliate_links_target_kind_check
          CHECK (target_kind IN (${list(AFFILIATE_TARGET_KINDS)})),
        CONSTRAINT affiliate_links_venue_is_business
          CHECK (target_kind <> 'venue' OR target_id = business_id)
      )
    `);
    await queryRunner.query(
      `CREATE INDEX affiliate_links_partner ON affiliate_links (partner_id, id DESC)`,
    );

    await queryRunner.query(`
      CREATE TABLE affiliate_clicks (
        id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
        link_id uuid NOT NULL REFERENCES affiliate_links (id),
        partner_id uuid NOT NULL REFERENCES partners (id),
        surface text NOT NULL,
        clicked_at timestamptz NOT NULL,
        expires_at timestamptz NOT NULL,
        invalid_reason text,
        user_id uuid,
        claimed_at timestamptz,
        CONSTRAINT affiliate_clicks_surface_check CHECK (surface IN (${list(AFFILIATE_CLICK_SURFACES)})),
        -- NULL passes a CHECK, so the plain form holds for a valid click too and
        -- stays visible to check-catalogues.test.ts.
        CONSTRAINT affiliate_clicks_invalid_reason_check
          CHECK (invalid_reason IN (${list(AFFILIATE_CLICK_INVALID_REASONS)})),
        CONSTRAINT affiliate_clicks_window CHECK (expires_at > clicked_at),
        CONSTRAINT affiliate_clicks_claimed_has_instant CHECK (user_id IS NULL OR claimed_at IS NOT NULL)
      )
    `);
    await queryRunner.query(`
      CREATE INDEX affiliate_clicks_user ON affiliate_clicks (user_id, clicked_at DESC)
      WHERE user_id IS NOT NULL
    `);
    await queryRunner.query(
      `CREATE INDEX affiliate_clicks_link ON affiliate_clicks (link_id, clicked_at DESC)`,
    );

    await queryRunner.query(`
      CREATE TABLE affiliate_conversions (
        id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
        source text NOT NULL,
        source_id uuid NOT NULL,
        click_id uuid NOT NULL REFERENCES affiliate_clicks (id),
        link_id uuid NOT NULL REFERENCES affiliate_links (id),
        partner_id uuid NOT NULL REFERENCES partners (id),
        buyer_user_id uuid,
        target_kind text NOT NULL,
        product_id uuid,
        business_id uuid NOT NULL,
        region char(2),
        amount_minor bigint NOT NULL CHECK (amount_minor >= 0),
        currency char(3) NOT NULL,
        clicked_at timestamptz NOT NULL,
        occurred_at timestamptz NOT NULL,
        state text NOT NULL,
        refusal_reason text,
        fee_terms_json jsonb,
        reversed_at timestamptz,
        created_at timestamptz NOT NULL DEFAULT now(),
        CONSTRAINT affiliate_conversions_source_unique UNIQUE (source, source_id),
        CONSTRAINT affiliate_conversions_source_check
          CHECK (source IN (${list(AFFILIATE_CONVERSION_SOURCES)})),
        CONSTRAINT affiliate_conversions_target_kind_check
          CHECK (target_kind IN (${list(AFFILIATE_TARGET_KINDS)})),
        CONSTRAINT affiliate_conversions_state_check
          CHECK (state IN (${list(AFFILIATE_CONVERSION_STATES)})),
        CONSTRAINT affiliate_conversions_refusal_reason_check
          CHECK (refusal_reason IN (${list(AFFILIATE_REFUSAL_REASONS)})),
        CONSTRAINT affiliate_conversions_refused_has_reason
          CHECK ((state = 'refused') = (refusal_reason IS NOT NULL)),
        CONSTRAINT affiliate_conversions_refused_has_no_terms
          CHECK (state <> 'refused' OR fee_terms_json IS NULL),
        CONSTRAINT affiliate_conversions_reversed_has_instant
          CHECK ((state = 'reversed') = (reversed_at IS NOT NULL)),
        CONSTRAINT affiliate_conversions_in_window CHECK (occurred_at >= clicked_at)
      )
    `);
    await queryRunner.query(
      `CREATE INDEX affiliate_conversions_partner ON affiliate_conversions (partner_id, id DESC)`,
    );
    await queryRunner.query(
      `CREATE INDEX affiliate_conversions_state ON affiliate_conversions (state, id DESC)`,
    );
    await queryRunner.query(`
      CREATE FUNCTION affiliate_conversions_guard() RETURNS trigger AS $$
      BEGIN
        IF NEW.fee_terms_json IS DISTINCT FROM OLD.fee_terms_json
           OR NEW.amount_minor <> OLD.amount_minor
           OR NEW.currency <> OLD.currency
           OR NEW.partner_id <> OLD.partner_id
           OR NEW.click_id <> OLD.click_id THEN
          RAISE EXCEPTION 'affiliate_conversions: a conversion''s terms are fixed when it is written'
            USING ERRCODE = '0A000';
        END IF;
        IF NEW.state <> OLD.state AND NOT (OLD.state = 'attributed' AND NEW.state = 'reversed') THEN
          RAISE EXCEPTION 'affiliate_conversions: % cannot become %', OLD.state, NEW.state
            USING ERRCODE = '0A000';
        END IF;
        RETURN NEW;
      END;
      $$ LANGUAGE plpgsql
    `);
    await queryRunner.query(`
      CREATE TRIGGER affiliate_conversions_guard
      BEFORE UPDATE ON affiliate_conversions
      FOR EACH ROW EXECUTE FUNCTION affiliate_conversions_guard()
    `);

    await queryRunner.query(`
      CREATE TABLE affiliate_commission_entries (
        id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
        conversion_id uuid NOT NULL REFERENCES affiliate_conversions (id),
        partner_id uuid NOT NULL REFERENCES partners (id),
        kind text NOT NULL,
        amount_minor bigint NOT NULL CHECK (amount_minor > 0),
        currency char(3) NOT NULL,
        fee_schedule_id uuid,
        created_at timestamptz NOT NULL DEFAULT now(),
        CONSTRAINT affiliate_commission_entries_kind_check
          CHECK (kind IN (${list(AFFILIATE_ENTRY_KINDS)})),
        CONSTRAINT affiliate_commission_entries_once UNIQUE (conversion_id, kind)
      )
    `);
    await queryRunner.query(`
      CREATE INDEX affiliate_commission_entries_partner
        ON affiliate_commission_entries (partner_id, created_at)
    `);
    for (const statement of appendOnlyStatements('affiliate_commission_entries')) {
      // oxlint-disable-next-line no-await-in-loop -- DDL, one statement at a time.
      await queryRunner.query(statement);
    }
  }

  async down(queryRunner: QueryRunner): Promise<void> {
    const rows = (await queryRunner.query(
      `SELECT (SELECT count(*) FROM fee_schedule WHERE stream = 'affiliate_commission')
            + (SELECT count(*) FROM transactions WHERE stream = 'affiliate_commission') AS n`,
    )) as { n: string }[];
    if (Number(rows[0]?.n ?? 0) > 0) {
      // Fee rows are never edited and transactions are the ledger.
      throw new Error('Refusing to revert: affiliate_commission rows exist.');
    }
    await queryRunner.query(
      `DROP TRIGGER IF EXISTS affiliate_commission_entries_no_truncate ON affiliate_commission_entries`,
    );
    await queryRunner.query(
      `DROP TRIGGER IF EXISTS affiliate_commission_entries_no_change ON affiliate_commission_entries`,
    );
    await queryRunner.query(`DROP TABLE IF EXISTS affiliate_commission_entries`);
    await queryRunner.query(`DROP FUNCTION IF EXISTS affiliate_commission_entries_append_only()`);
    await queryRunner.query(
      `DROP TRIGGER IF EXISTS affiliate_conversions_guard ON affiliate_conversions`,
    );
    await queryRunner.query(`DROP TABLE IF EXISTS affiliate_conversions`);
    await queryRunner.query(`DROP FUNCTION IF EXISTS affiliate_conversions_guard()`);
    await queryRunner.query(`DROP TABLE IF EXISTS affiliate_clicks`);
    await queryRunner.query(`DROP TABLE IF EXISTS affiliate_links`);
    await queryRunner.query(`DROP TABLE IF EXISTS partner_contracts`);
    await queryRunner.query(`DROP TABLE IF EXISTS partners`);
    await writeStreamChecks(queryRunner, PRE_P106C_STREAMS);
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
