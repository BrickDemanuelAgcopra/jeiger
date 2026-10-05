/**
 * Syndicated and email advertising — P106e · TASK-106e (`MON-3` "syndicated
 * and email ads"; feature map §39; ADR-166).
 *
 * ## What one row is
 *
 * | table | what one row is |
 * |---|---|
 * | `ad_networks` | one third-party ad network and the adapter that talks to it |
 * | `ad_syndication_optins` | one auction campaign a business opted in to network reach |
 * | `ad_syndications` | where one campaign stands with one network |
 * | `ad_syndication_daily` | one campaign's delivery at one network on one UTC day, and the network's share |
 * | `email_ad_slots` | one position in one email template (the slot manager) |
 * | `email_ad_bookings` | one campaign booked into one slot for a span of days, up to a number of sends |
 * | `email_ad_sends` | one booking's units in one page of one send — the click token |
 * | `email_ad_slot_daily` | one slot's fill on one UTC day: who was considered, filled, suppressed, capped |
 *
 * ## What the database holds
 *
 * 1. **A day's revenue-share terms never change** (`ad_syndication_daily_guard`):
 *    a network may restate its figures, but the fee row cited, its terms and
 *    the row's identity are fixed at the first report. The share and the net
 *    always sum to the gross, and the share never exceeds it.
 * 2. **A booking's terms never change** (`email_ad_bookings_guard`): the slot,
 *    campaign, dates, sends allowed and the price fixed at the request.
 * 3. **A booking never sends past its allowance** (`sends <= max_sends`).
 * 4. **One slot per template and position**, one row per campaign and
 *    network, one daily row per network, campaign and day, one send row per
 *    send group and booking.
 * 5. `fee_schedule` and `transactions` learn `ad_email` and
 *    `ad_syndication_share`.
 *
 * ## Nothing names a recipient
 *
 * A send row counts recipients; the frequency cap lives in Redis under a
 * salted key. The `*_by` accounts and `business_id` are other modules' rows —
 * the P43 position. Inside the module every reference is a foreign key.
 */

import {
  AD_NETWORK_STATUSES,
  AD_SYNDICATION_STATUSES,
  EMAIL_AD_BOOKING_STATUSES,
  EMAIL_AD_POSITIONS,
  EMAIL_AD_SLOT_STATUSES,
  EMAIL_AD_TEMPLATES,
  FEE_STREAMS,
} from '@jeiger/contracts';
import type { MigrationInterface, QueryRunner } from 'typeorm';

/** `'a', 'b'` — written from the catalogue, never by hand. */
const list = (values: readonly string[]): string => values.map((value) => `'${value}'`).join(', ');

const NEW_STREAMS = ['ad_email', 'ad_syndication_share'];
/** The catalogue before this migration, for `down`. */
const PRE_P106E_STREAMS = FEE_STREAMS.filter((stream) => !NEW_STREAMS.includes(stream));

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

export class SyndicatedEmailAds1789011100000 implements MigrationInterface {
  name = 'SyndicatedEmailAds1789011100000';

  async up(queryRunner: QueryRunner): Promise<void> {
    await writeStreamChecks(queryRunner, FEE_STREAMS);

    /* ------------------------------------------------------------ syndication */

    await queryRunner.query(`
      CREATE TABLE ad_networks (
        id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
        key text NOT NULL,
        name text NOT NULL CHECK (char_length(name) BETWEEN 1 AND 80),
        adapter text NOT NULL,
        status text NOT NULL DEFAULT 'draft',
        created_by uuid,
        activated_at timestamptz,
        retired_at timestamptz,
        created_at timestamptz NOT NULL DEFAULT now(),
        updated_at timestamptz NOT NULL DEFAULT now(),
        CONSTRAINT ad_networks_key_unique UNIQUE (key),
        CONSTRAINT ad_networks_status_check CHECK (status IN (${list(AD_NETWORK_STATUSES)})),
        CONSTRAINT ad_networks_key_check CHECK (key ~ '^[a-z][a-z0-9_]{1,39}$'),
        CONSTRAINT ad_networks_adapter_check CHECK (adapter ~ '^[a-z][a-z0-9_]{1,39}$'),
        CONSTRAINT ad_networks_activated_check CHECK (status <> 'active' OR activated_at IS NOT NULL),
        CONSTRAINT ad_networks_retired_check CHECK ((status = 'retired') = (retired_at IS NOT NULL))
      )
    `);

    await queryRunner.query(`
      CREATE TABLE ad_syndication_optins (
        campaign_id uuid PRIMARY KEY REFERENCES ad_campaigns (id),
        business_id uuid NOT NULL,
        opted_in_by uuid,
        opted_in_at timestamptz NOT NULL DEFAULT now(),
        withdrawn_by uuid,
        withdrawn_at timestamptz,
        CONSTRAINT ad_syndication_optins_withdrawn_check
          CHECK (withdrawn_at IS NULL OR withdrawn_at >= opted_in_at)
      )
    `);
    await queryRunner.query(
      `CREATE INDEX ad_syndication_optins_business_idx ON ad_syndication_optins (business_id)`,
    );

    await queryRunner.query(`
      CREATE TABLE ad_syndications (
        id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
        campaign_id uuid NOT NULL REFERENCES ad_campaigns (id),
        network_id uuid NOT NULL REFERENCES ad_networks (id),
        status text NOT NULL DEFAULT 'pending',
        external_ref text,
        synced_at timestamptz,
        withdrawn_at timestamptz,
        attempts integer NOT NULL DEFAULT 0 CHECK (attempts >= 0),
        last_error text,
        created_at timestamptz NOT NULL DEFAULT now(),
        updated_at timestamptz NOT NULL DEFAULT now(),
        CONSTRAINT ad_syndications_pair_unique UNIQUE (campaign_id, network_id),
        CONSTRAINT ad_syndications_status_check CHECK (status IN (${list(AD_SYNDICATION_STATUSES)})),
        CONSTRAINT ad_syndications_synced_check
          CHECK (status <> 'synced' OR (external_ref IS NOT NULL AND synced_at IS NOT NULL)),
        CONSTRAINT ad_syndications_ref_check
          CHECK (external_ref IS NULL OR char_length(external_ref) BETWEEN 1 AND 200)
      )
    `);
    await queryRunner.query(
      `CREATE INDEX ad_syndications_network_idx ON ad_syndications (network_id, status)`,
    );

    await queryRunner.query(`
      CREATE TABLE ad_syndication_daily (
        id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
        network_id uuid NOT NULL REFERENCES ad_networks (id),
        campaign_id uuid NOT NULL REFERENCES ad_campaigns (id),
        day date NOT NULL,
        impressions bigint NOT NULL CHECK (impressions >= 0),
        clicks bigint NOT NULL CHECK (clicks >= 0),
        currency char(3) NOT NULL,
        gross_minor bigint NOT NULL CHECK (gross_minor >= 0),
        fee_schedule_id uuid,
        fee_terms_json jsonb,
        network_share_minor bigint NOT NULL,
        net_minor bigint NOT NULL,
        reported_at timestamptz NOT NULL DEFAULT now(),
        updated_at timestamptz NOT NULL DEFAULT now(),
        CONSTRAINT ad_syndication_daily_unique UNIQUE (network_id, campaign_id, day),
        CONSTRAINT ad_syndication_daily_share_check
          CHECK (network_share_minor BETWEEN 0 AND gross_minor),
        CONSTRAINT ad_syndication_daily_sum_check
          CHECK (network_share_minor + net_minor = gross_minor),
        CONSTRAINT ad_syndication_daily_terms_check
          CHECK ((fee_schedule_id IS NULL) = (fee_terms_json IS NULL)),
        CONSTRAINT ad_syndication_daily_unpriced_check
          CHECK (fee_terms_json IS NOT NULL OR network_share_minor = 0)
      )
    `);
    await queryRunner.query(
      `CREATE INDEX ad_syndication_daily_day_idx ON ad_syndication_daily (day, network_id)`,
    );
    await queryRunner.query(`
      CREATE FUNCTION ad_syndication_daily_guard() RETURNS trigger AS $$
      BEGIN
        IF TG_OP = 'DELETE' THEN
          RAISE EXCEPTION 'ad_syndication_daily rows are never deleted' USING ERRCODE = '0A000';
        END IF;
        IF NEW.network_id <> OLD.network_id OR NEW.campaign_id <> OLD.campaign_id
           OR NEW.day <> OLD.day OR NEW.currency <> OLD.currency
           OR NEW.fee_schedule_id IS DISTINCT FROM OLD.fee_schedule_id
           OR NEW.fee_terms_json IS DISTINCT FROM OLD.fee_terms_json THEN
          RAISE EXCEPTION 'a reported day keeps its terms' USING ERRCODE = '0A000';
        END IF;
        RETURN NEW;
      END;
      $$ LANGUAGE plpgsql
    `);
    await queryRunner.query(`
      CREATE TRIGGER ad_syndication_daily_guard
      BEFORE UPDATE OR DELETE ON ad_syndication_daily
      FOR EACH ROW EXECUTE FUNCTION ad_syndication_daily_guard()
    `);

    /* ------------------------------------------------------------------ email */

    await queryRunner.query(`
      CREATE TABLE email_ad_slots (
        id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
        template_key text NOT NULL,
        position text NOT NULL,
        name text NOT NULL CHECK (char_length(name) BETWEEN 1 AND 80),
        status text NOT NULL DEFAULT 'draft',
        created_by uuid,
        created_at timestamptz NOT NULL DEFAULT now(),
        updated_at timestamptz NOT NULL DEFAULT now(),
        CONSTRAINT email_ad_slots_place_unique UNIQUE (template_key, position),
        CONSTRAINT email_ad_slots_template_check CHECK (template_key IN (${list(EMAIL_AD_TEMPLATES)})),
        CONSTRAINT email_ad_slots_position_check CHECK (position IN (${list(EMAIL_AD_POSITIONS)})),
        CONSTRAINT email_ad_slots_status_check CHECK (status IN (${list(EMAIL_AD_SLOT_STATUSES)}))
      )
    `);

    await queryRunner.query(`
      CREATE TABLE email_ad_bookings (
        id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
        slot_id uuid NOT NULL REFERENCES email_ad_slots (id),
        campaign_id uuid NOT NULL REFERENCES ad_campaigns (id),
        business_id uuid NOT NULL,
        starts_on date NOT NULL,
        ends_on date NOT NULL,
        max_sends integer NOT NULL CHECK (max_sends > 0),
        sends integer NOT NULL DEFAULT 0,
        clicks integer NOT NULL DEFAULT 0 CHECK (clicks >= 0),
        currency char(3) NOT NULL,
        fee_schedule_id uuid NOT NULL,
        fee_terms_json jsonb NOT NULL,
        price_per_thousand_minor bigint NOT NULL CHECK (price_per_thousand_minor >= 0),
        status text NOT NULL DEFAULT 'in_review',
        requested_by uuid,
        decided_by uuid,
        decided_at timestamptz,
        decision_note text,
        cancelled_by uuid,
        cancelled_at timestamptz,
        created_at timestamptz NOT NULL DEFAULT now(),
        updated_at timestamptz NOT NULL DEFAULT now(),
        CONSTRAINT email_ad_bookings_status_check CHECK (status IN (${list(EMAIL_AD_BOOKING_STATUSES)})),
        CONSTRAINT email_ad_bookings_dates_check CHECK (ends_on >= starts_on),
        CONSTRAINT email_ad_bookings_sends_check CHECK (sends BETWEEN 0 AND max_sends),
        CONSTRAINT email_ad_bookings_decided_check
          CHECK (status NOT IN ('approved', 'rejected') OR decided_at IS NOT NULL),
        CONSTRAINT email_ad_bookings_cancelled_check
          CHECK ((status = 'cancelled') = (cancelled_at IS NOT NULL))
      )
    `);
    await queryRunner.query(
      `CREATE INDEX email_ad_bookings_live_idx ON email_ad_bookings (slot_id, status, starts_on, ends_on)`,
    );
    await queryRunner.query(
      `CREATE INDEX email_ad_bookings_business_idx ON email_ad_bookings (business_id, created_at DESC)`,
    );
    await queryRunner.query(`
      CREATE FUNCTION email_ad_bookings_guard() RETURNS trigger AS $$
      BEGIN
        IF TG_OP = 'DELETE' THEN
          RAISE EXCEPTION 'email_ad_bookings rows are never deleted' USING ERRCODE = '0A000';
        END IF;
        IF NEW.slot_id <> OLD.slot_id OR NEW.campaign_id <> OLD.campaign_id
           OR NEW.business_id <> OLD.business_id
           OR NEW.starts_on <> OLD.starts_on OR NEW.ends_on <> OLD.ends_on
           OR NEW.max_sends <> OLD.max_sends OR NEW.currency <> OLD.currency
           OR NEW.fee_schedule_id <> OLD.fee_schedule_id
           OR NEW.fee_terms_json IS DISTINCT FROM OLD.fee_terms_json
           OR NEW.price_per_thousand_minor <> OLD.price_per_thousand_minor THEN
          RAISE EXCEPTION 'a booking keeps the terms it was requested on' USING ERRCODE = '0A000';
        END IF;
        IF NEW.sends < OLD.sends OR NEW.clicks < OLD.clicks THEN
          RAISE EXCEPTION 'a booking''s sends and clicks only grow' USING ERRCODE = '0A000';
        END IF;
        RETURN NEW;
      END;
      $$ LANGUAGE plpgsql
    `);
    await queryRunner.query(`
      CREATE TRIGGER email_ad_bookings_guard
      BEFORE UPDATE OR DELETE ON email_ad_bookings
      FOR EACH ROW EXECUTE FUNCTION email_ad_bookings_guard()
    `);

    await queryRunner.query(`
      CREATE TABLE email_ad_sends (
        id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
        booking_id uuid NOT NULL REFERENCES email_ad_bookings (id),
        send_key text NOT NULL CHECK (char_length(send_key) BETWEEN 1 AND 200),
        day date NOT NULL,
        recipients integer NOT NULL CHECK (recipients >= 0),
        clicks integer NOT NULL DEFAULT 0 CHECK (clicks >= 0),
        created_at timestamptz NOT NULL DEFAULT now(),
        CONSTRAINT email_ad_sends_group_unique UNIQUE (send_key, booking_id)
      )
    `);
    await queryRunner.query(
      `CREATE INDEX email_ad_sends_booking_idx ON email_ad_sends (booking_id, day)`,
    );

    await queryRunner.query(`
      CREATE TABLE email_ad_slot_daily (
        slot_id uuid NOT NULL REFERENCES email_ad_slots (id),
        day date NOT NULL,
        considered integer NOT NULL DEFAULT 0 CHECK (considered >= 0),
        filled integer NOT NULL DEFAULT 0 CHECK (filled >= 0),
        suppressed_premium integer NOT NULL DEFAULT 0 CHECK (suppressed_premium >= 0),
        capped integer NOT NULL DEFAULT 0 CHECK (capped >= 0),
        unfilled integer NOT NULL DEFAULT 0 CHECK (unfilled >= 0),
        PRIMARY KEY (slot_id, day),
        CONSTRAINT email_ad_slot_daily_sum_check
          CHECK (filled + suppressed_premium + capped + unfilled = considered)
      )
    `);
  }

  async down(queryRunner: QueryRunner): Promise<void> {
    const rows = (await queryRunner.query(
      `SELECT (SELECT count(*) FROM fee_schedule WHERE stream IN (${list(NEW_STREAMS)}))
            + (SELECT count(*) FROM transactions WHERE stream IN (${list(NEW_STREAMS)})) AS n`,
    )) as { n: string }[];
    if (Number(rows[0]?.n ?? 0) > 0) {
      // Fee rows are never edited and transactions are the ledger.
      throw new Error('Refusing to revert: ad_email or ad_syndication_share rows exist.');
    }
    await queryRunner.query(`DROP TABLE IF EXISTS email_ad_slot_daily`);
    await queryRunner.query(`DROP TABLE IF EXISTS email_ad_sends`);
    await queryRunner.query(`DROP TRIGGER IF EXISTS email_ad_bookings_guard ON email_ad_bookings`);
    await queryRunner.query(`DROP TABLE IF EXISTS email_ad_bookings`);
    await queryRunner.query(`DROP FUNCTION IF EXISTS email_ad_bookings_guard()`);
    await queryRunner.query(`DROP TABLE IF EXISTS email_ad_slots`);
    await queryRunner.query(
      `DROP TRIGGER IF EXISTS ad_syndication_daily_guard ON ad_syndication_daily`,
    );
    await queryRunner.query(`DROP TABLE IF EXISTS ad_syndication_daily`);
    await queryRunner.query(`DROP FUNCTION IF EXISTS ad_syndication_daily_guard()`);
    await queryRunner.query(`DROP TABLE IF EXISTS ad_syndications`);
    await queryRunner.query(`DROP TABLE IF EXISTS ad_syndication_optins`);
    await queryRunner.query(`DROP TABLE IF EXISTS ad_networks`);
    await writeStreamChecks(queryRunner, PRE_P106E_STREAMS);
  }
}
