/**
 * The fee schedule, the ledger and everything billing — `PAY-1`, `PLAN-3`,
 * `MON-1` (P26 · TASK-026).
 *
 * PDD §5.2 gives two of these twelve tables and gives them in full:
 *
 * ```sql
 * fee_schedule(id, stream, region, plan_id NULL, partner_id NULL, effective_date,
 *              fee_type, value, currency, min, max, active)
 * transactions(id, type, payer_id, payee_id, event_id NULL, gift_id NULL, amount,
 *              fee_amount, currency, provider, provider_ref, status, created_at)
 * ```
 *
 * Every one of those columns is here under that name. The columns added beyond
 * them are each traceable to a sentence somebody wrote: `stream` and `surface`
 * on `transactions` are `MON-5`'s "by stream/region/plan/surface" and feature
 * map §39's "attribution (originating surface)"; `tiers_json` on `fee_schedule`
 * is the P26 prompt's `fee_type … tiered`; `tax_amount` is feature map §28's
 * "taxes"; `refunded_amount` and `parent_transaction_id` are what make a refund
 * a row rather than an edit.
 *
 * The other ten tables are the machinery `PAY-1` and `PLAN-3` name and PDD §5.2
 * does not abridge into a schema: billing profiles and saved methods, the
 * commerce-side subscription record, invoices, coupons and their redemptions,
 * Connect payout accounts and their payouts, disputes, and the webhook log.
 *
 * ## Nine properties the database establishes
 *
 * 1. **The ledger's money cannot be edited.** A `BEFORE UPDATE` trigger on
 *    `transactions` refuses any statement that changes `type`, `amount`,
 *    `fee_amount`, `tax_amount`, `currency`, `stream`, `surface`, `provider`,
 *    `parent_transaction_id` or `created_at`. `status`, `refunded_amount`,
 *    `provider_ref` and `updated_at` remain writable, because a payment
 *    genuinely has a lifecycle. This is CLAUDE.md's "never mutate
 *    audit/ledger/game-log rows" made enforceable without freezing the columns
 *    that have to move — and it is a trigger rather than a convention because
 *    the ledger will have more than one writer over this system's life.
 *
 *    **`payer_id` and `payee_id` are deliberately outside the trigger's list.**
 *    An `AUTH-6` erasure may not delete a financial record — it is kept under a
 *    legal obligation — so what it does instead is *detach* it, nulling the two
 *    pointers at the account. Freezing them would make the ledger the one place
 *    an erasure could not reach. Nothing else ever writes them: they are set at
 *    insert and nulled once.
 *
 * 2. **A refund can never exceed what it refunds.** `refunded_amount <= amount`
 *    as a CHECK, and `transactions_refund_within_parent()` re-totals the
 *    parent's live children on every reversal insert and refuses one that would
 *    take the total past the parent. The CHECK alone would not do it: two
 *    concurrent partial refunds each see a stale `refunded_amount`, so the
 *    trigger takes a row lock on the parent first.
 *
 * 3. **A reversal names its parent and nothing else may.** `CHECK ((type IN
 *    ('refund','chargeback')) = (parent_transaction_id IS NOT NULL))`, written
 *    as an equality so the constraint states the whole rule rather than half of
 *    it, and a self-reference is refused (`id <> parent_transaction_id`).
 *
 * 4. **A fee is never larger than what it is taken from**, and neither is
 *    negative: `CHECK (fee_amount >= 0 AND fee_amount <= amount)`. PDD §13
 *    requires `fee_amount` on every charge, so the column is `NOT NULL DEFAULT 0`
 *    — "no fee applied" and "not yet attributed" must not be the same value.
 *
 * 5. **A replayed webhook is a no-op**, and it is the database that says so:
 *    `UNIQUE (provider, event_id)` on `webhook_events`. The handler inserts
 *    first and dispatches only if the insert won, so two deliveries racing each
 *    other resolve to one dispatch rather than two — the shape `CaseStore`
 *    arrived at in P25 after learning that catching a unique violation *inside*
 *    a transaction aborts it.
 *
 * 6. **One live payout account per owner, one default payment method per
 *    account, one entitling subscription per plan per account.** Three partial
 *    unique indexes. Each replaces a read-then-write that two concurrent
 *    requests would both pass.
 *
 * 7. **A coupon is redeemable once per account.** `UNIQUE (coupon_id, user_id)`
 *    on `coupon_redemptions`. A coupon redeemable twice by one person is a
 *    price change, not a promotion.
 *
 * 8. **A `pct` fee has a value and a `tiered` fee has a ladder**, never both
 *    and never neither — the same two CHECKs `FeeScheduleInputSchema` applies at
 *    the boundary, because the console is not the only writer this table will
 *    ever have.
 *
 * 9. **Every enum column is CHECK-constrained against the contract's list**,
 *    interpolated from `@jeiger/contracts` rather than retyped, so a value added
 *    to a vocabulary and not to the database fails at migration time instead of
 *    at insert time six weeks later.
 *
 * ## What this migration deliberately does not do
 *
 * **It creates no foreign key to `users`, `businesses`, `plans` or `events`
 * except one.** `user_id` columns follow `user_subscriptions`' precedent: an
 * `AUTH-6` erasure removes these rows through the data-rights registry, in an
 * order that deletes the `users` row *last*, and a cascade would make commerce's
 * rows the one thing that survives a partial erasure. The exception is
 * `billing_subscriptions.plan_id → plans(id) ON DELETE RESTRICT`, which mirrors
 * `user_subscriptions` exactly: a plan with subscribers is retired, never
 * deleted.
 *
 * **It seeds nothing.** `fee_schedule` and `coupons` ship empty, for the reason
 * `entitlements` does (PRD §12 question 33): a commission percentage and a
 * discount are commercial decisions, and the one place nobody re-reads a guess
 * is the table that looks like it is working. Every `billing.*` config row
 * arrives through `insertConfigDefaults` like every other key, and the two that
 * are licensing determinations arrive with no value at all.
 */

import type { MigrationInterface, QueryRunner } from 'typeorm';

import {
  COMMERCE_SURFACES,
  CONNECT_ACCOUNT_STATUSES,
  COUPON_DURATIONS,
  COUPON_KINDS,
  DISPUTE_STATUSES,
  FEE_STREAMS,
  FEE_TYPES,
  INVOICE_STATUSES,
  PAYMENT_PROVIDERS,
  PAYOUT_ACCOUNT_OWNERS,
  PAYOUT_STATUSES,
  SUBSCRIPTION_CANCEL_REASONS,
  SUBSCRIPTION_STATUSES,
  TRANSACTION_STATUSES,
  TRANSACTION_TYPES,
  WEBHOOK_PROVIDERS,
  WEBHOOK_STATUSES,
} from '@jeiger/contracts';

/** `'a', 'b', 'c'` — for a CHECK built from a contract's closed list (property 9). */
const list = (values: readonly string[]): string => values.map((value) => `'${value}'`).join(', ');

export class CreateCommerceTables1789001900000 implements MigrationInterface {
  name = 'CreateCommerceTables1789001900000';

  async up(queryRunner: QueryRunner): Promise<void> {
    /* --------------------------------------------------------- fee_schedule */

    await queryRunner.query(`
      CREATE TABLE fee_schedule (
        id             uuid        PRIMARY KEY DEFAULT gen_random_uuid(),
        stream         text        NOT NULL,
        region         char(2),
        plan_id        uuid,
        partner_id     uuid,
        effective_date timestamptz NOT NULL,
        fee_type       text        NOT NULL,
        value          int,
        tiers_json     jsonb,
        currency       char(3)     NOT NULL,
        min            bigint,
        max            bigint,
        active         boolean     NOT NULL DEFAULT true,
        note           text,
        updated_by     uuid,
        created_at     timestamptz NOT NULL DEFAULT now(),
        updated_at     timestamptz NOT NULL DEFAULT now(),
        CONSTRAINT fee_schedule_stream_check CHECK (stream IN (${list(FEE_STREAMS)})),
        CONSTRAINT fee_schedule_type_check CHECK (fee_type IN (${list(FEE_TYPES)})),
        -- Property 8, both halves, as equalities so each states a whole rule.
        CONSTRAINT fee_schedule_tiers_check
          CHECK ((fee_type = 'tiered') = (tiers_json IS NOT NULL)),
        CONSTRAINT fee_schedule_value_check
          CHECK (fee_type = 'tiered' OR value IS NOT NULL),
        -- Basis points for pct, minor units for fixed; both non-negative
        -- integers, which is the whole of "no float money" at this layer.
        CONSTRAINT fee_schedule_value_range_check
          CHECK (value IS NULL OR (value >= 0 AND value <= 1000000)),
        CONSTRAINT fee_schedule_bounds_check
          CHECK (min IS NULL OR max IS NULL OR min <= max),
        CONSTRAINT fee_schedule_min_check CHECK (min IS NULL OR min >= 0),
        CONSTRAINT fee_schedule_max_check CHECK (max IS NULL OR max >= 0),
        CONSTRAINT fee_schedule_region_check CHECK (region IS NULL OR region ~ '^[A-Z]{2}$'),
        CONSTRAINT fee_schedule_currency_check CHECK (currency ~ '^[A-Z]{3}$')
      )
    `);

    /*
     * The resolver's one read: every candidate row for a stream, newest first.
     *
     * It deliberately does *not* index the four dimension columns. The
     * specificity ladder is applied in `rankFeeCandidates` over the (small) set
     * of rows for one stream, because the ladder's order is a config value —
     * `commerce.fee_schedule_ref.resolution_order` — and an index built around
     * a fixed order would stop helping the moment an operator changed it. A
     * stream with enough rows for that to matter is a stream nobody is
     * maintaining.
     */
    await queryRunner.query(
      `CREATE INDEX fee_schedule_lookup_idx
         ON fee_schedule (stream, effective_date DESC)
         WHERE active`,
    );
    await queryRunner.query(
      `CREATE INDEX fee_schedule_partner_idx ON fee_schedule (partner_id)
         WHERE partner_id IS NOT NULL`,
    );

    /* --------------------------------------------------------- transactions */

    await queryRunner.query(`
      CREATE TABLE transactions (
        id                    uuid        PRIMARY KEY DEFAULT gen_random_uuid(),
        type                  text        NOT NULL,
        payer_id              uuid,
        payee_id              uuid,
        event_id              uuid,
        gift_id               uuid,
        amount                bigint      NOT NULL,
        fee_amount            bigint      NOT NULL DEFAULT 0,
        tax_amount            bigint      NOT NULL DEFAULT 0,
        refunded_amount       bigint      NOT NULL DEFAULT 0,
        currency              char(3)     NOT NULL,
        stream                text,
        surface               text        NOT NULL,
        region                char(2),
        plan_id               uuid,
        provider              text        NOT NULL,
        provider_ref          text,
        status                text        NOT NULL,
        parent_transaction_id uuid        REFERENCES transactions (id) ON DELETE RESTRICT,
        fee_schedule_id       uuid        REFERENCES fee_schedule (id) ON DELETE SET NULL,
        metadata              jsonb       NOT NULL DEFAULT '{}'::jsonb,
        created_at            timestamptz NOT NULL DEFAULT now(),
        updated_at            timestamptz NOT NULL DEFAULT now(),
        CONSTRAINT transactions_type_check CHECK (type IN (${list(TRANSACTION_TYPES)})),
        CONSTRAINT transactions_status_check CHECK (status IN (${list(TRANSACTION_STATUSES)})),
        CONSTRAINT transactions_surface_check CHECK (surface IN (${list(COMMERCE_SURFACES)})),
        CONSTRAINT transactions_provider_check CHECK (provider IN (${list(PAYMENT_PROVIDERS)})),
        CONSTRAINT transactions_stream_check
          CHECK (stream IS NULL OR stream IN (${list(FEE_STREAMS)})),
        -- Property 4.
        CONSTRAINT transactions_amount_check CHECK (amount >= 0),
        CONSTRAINT transactions_fee_check CHECK (fee_amount >= 0 AND fee_amount <= amount),
        CONSTRAINT transactions_tax_check CHECK (tax_amount >= 0),
        -- Property 2, the part a single row can state.
        CONSTRAINT transactions_refunded_check
          CHECK (refunded_amount >= 0 AND refunded_amount <= amount),
        -- Property 3.
        CONSTRAINT transactions_reversal_check
          CHECK ((type IN ('refund', 'chargeback')) = (parent_transaction_id IS NOT NULL)),
        CONSTRAINT transactions_self_parent_check
          CHECK (parent_transaction_id IS NULL OR parent_transaction_id <> id),
        CONSTRAINT transactions_currency_check CHECK (currency ~ '^[A-Z]{3}$'),
        CONSTRAINT transactions_region_check CHECK (region IS NULL OR region ~ '^[A-Z]{2}$')
      )
    `);

    /*
     * One row per provider reference, so a webhook that reports the same
     * PaymentIntent twice cannot produce two ledger rows.
     *
     * Partial on `provider_ref IS NOT NULL` because an `adjustment` made from
     * the finance console has no processor reference, and several of them in a
     * day is ordinary.
     */
    await queryRunner.query(
      `CREATE UNIQUE INDEX transactions_provider_ref_unique
         ON transactions (provider, provider_ref)
         WHERE provider_ref IS NOT NULL`,
    );
    /** "My purchase history" — feature map §29's lifecycle row. */
    await queryRunner.query(
      `CREATE INDEX transactions_payer_idx ON transactions (payer_id, created_at DESC)
         WHERE payer_id IS NOT NULL`,
    );
    /** "What is owed to this business" — the organizer/business Money page. */
    await queryRunner.query(
      `CREATE INDEX transactions_payee_idx ON transactions (payee_id, created_at DESC)
         WHERE payee_id IS NOT NULL`,
    );
    /** `MON-5`'s revenue roll-up: a window, then a group-by on the dimensions. */
    await queryRunner.query(
      `CREATE INDEX transactions_reporting_idx ON transactions (created_at DESC, status)`,
    );
    /** Every reversal of one charge — property 2's trigger, and the console's detail panel. */
    await queryRunner.query(
      `CREATE INDEX transactions_parent_idx ON transactions (parent_transaction_id)
         WHERE parent_transaction_id IS NOT NULL`,
    );

    /*
     * Property 1 — the ledger's money is immutable.
     *
     * `IS DISTINCT FROM` rather than `<>` throughout: a nullable column moving
     * from NULL to a value is a change, and `<>` answers NULL for that
     * comparison, which would let exactly the edits this trigger exists to stop
     * through. `provider_ref` is deliberately absent from the list — a charge
     * is recorded `pending` before the processor has answered with its id.
     */
    await queryRunner.query(`
      CREATE FUNCTION transactions_money_immutable() RETURNS trigger
      LANGUAGE plpgsql AS $$
      BEGIN
        IF NEW.type              IS DISTINCT FROM OLD.type
        OR NEW.amount            IS DISTINCT FROM OLD.amount
        OR NEW.fee_amount        IS DISTINCT FROM OLD.fee_amount
        OR NEW.tax_amount        IS DISTINCT FROM OLD.tax_amount
        OR NEW.currency          IS DISTINCT FROM OLD.currency
        OR NEW.stream            IS DISTINCT FROM OLD.stream
        OR NEW.surface           IS DISTINCT FROM OLD.surface
        OR NEW.provider          IS DISTINCT FROM OLD.provider
        OR NEW.parent_transaction_id IS DISTINCT FROM OLD.parent_transaction_id
        OR NEW.created_at        IS DISTINCT FROM OLD.created_at THEN
          RAISE EXCEPTION
            'transactions is an append-only ledger; only status, refunded_amount, provider_ref, metadata and the payer/payee pointers (AUTH-6 erasure) may change'
            USING ERRCODE = '0A000';
        END IF;
        RETURN NEW;
      END;
      $$
    `);
    await queryRunner.query(`
      CREATE TRIGGER transactions_no_money_edit
        BEFORE UPDATE ON transactions
        FOR EACH ROW EXECUTE FUNCTION transactions_money_immutable()
    `);

    /*
     * Statement-level, because TRUNCATE never fires a row-level trigger and is
     * the one statement that empties a ledger in a line. The same pairing
     * `admin_audit` has.
     */
    await queryRunner.query(`
      CREATE FUNCTION transactions_no_truncate() RETURNS trigger
      LANGUAGE plpgsql AS $$
      BEGIN
        RAISE EXCEPTION 'transactions is an append-only ledger; TRUNCATE is not permitted'
          USING ERRCODE = '0A000';
      END;
      $$
    `);
    await queryRunner.query(`
      CREATE TRIGGER transactions_no_truncate
        BEFORE TRUNCATE ON transactions
        FOR EACH STATEMENT EXECUTE FUNCTION transactions_no_truncate()
    `);

    /*
     * Property 2 — the half a CHECK cannot state.
     *
     * `FOR UPDATE` on the parent is what makes this safe under concurrency:
     * two partial refunds arriving together would each read the same stale
     * total and each pass. The lock serialises them, and the loser sees the
     * winner's row.
     *
     * A `failed` or `cancelled` reversal is excluded from the total, because it
     * moved no money — counting it would exhaust the parent's balance and make
     * the retry impossible.
     */
    await queryRunner.query(`
      CREATE FUNCTION transactions_refund_within_parent() RETURNS trigger
      LANGUAGE plpgsql AS $$
      DECLARE
        parent_amount   bigint;
        parent_currency char(3);
        returned        bigint;
      BEGIN
        IF NEW.parent_transaction_id IS NULL THEN
          RETURN NEW;
        END IF;

        SELECT amount, currency INTO parent_amount, parent_currency
          FROM transactions WHERE id = NEW.parent_transaction_id FOR UPDATE;

        IF parent_amount IS NULL THEN
          RAISE EXCEPTION 'reversal % names a transaction that does not exist', NEW.id
            USING ERRCODE = '23503';
        END IF;

        IF NEW.currency <> parent_currency THEN
          RAISE EXCEPTION 'reversal is % but the transaction it reverses is %',
            NEW.currency, parent_currency USING ERRCODE = '23514';
        END IF;

        SELECT COALESCE(SUM(amount), 0) INTO returned
          FROM transactions
         WHERE parent_transaction_id = NEW.parent_transaction_id
           AND id <> NEW.id
           AND status NOT IN ('failed', 'cancelled');

        IF returned + NEW.amount > parent_amount THEN
          RAISE EXCEPTION
            'reversals of % would total %, more than the % that was charged',
            NEW.parent_transaction_id, returned + NEW.amount, parent_amount
            USING ERRCODE = '23514';
        END IF;

        RETURN NEW;
      END;
      $$
    `);
    /*
     * On INSERT *and* on the UPDATE that revives a reversal: a refund recorded
     * `pending` and later moved to `succeeded` has to be re-totalled, because a
     * second refund may have been issued in between while the first did not
     * count.
     */
    await queryRunner.query(`
      CREATE TRIGGER transactions_refund_bounds
        BEFORE INSERT OR UPDATE OF status ON transactions
        FOR EACH ROW EXECUTE FUNCTION transactions_refund_within_parent()
    `);

    /* ----------------------------------------------------- billing_profiles */

    await queryRunner.query(`
      CREATE TABLE billing_profiles (
        user_id                    uuid        PRIMARY KEY,
        stripe_customer_id         text        UNIQUE,
        default_payment_method_id  uuid,
        country                    char(2),
        currency                   char(3),
        -- A jurisdiction's registration number the payer supplied. Not a
        -- national identifier and never used as one; it goes to Stripe Tax and
        -- onto the invoice, and nowhere else.
        tax_id                     text,
        created_at                 timestamptz NOT NULL DEFAULT now(),
        updated_at                 timestamptz NOT NULL DEFAULT now(),
        CONSTRAINT billing_profiles_country_check CHECK (country IS NULL OR country ~ '^[A-Z]{2}$'),
        CONSTRAINT billing_profiles_currency_check CHECK (currency IS NULL OR currency ~ '^[A-Z]{3}$')
      )
    `);

    /* ------------------------------------------------------ payment_methods */

    await queryRunner.query(`
      CREATE TABLE payment_methods (
        id                       uuid        PRIMARY KEY DEFAULT gen_random_uuid(),
        user_id                  uuid        NOT NULL,
        stripe_payment_method_id text        NOT NULL UNIQUE,
        kind                     text        NOT NULL,
        -- Brand, last four and expiry are what Stripe returns *about* a saved
        -- method and are outside PCI scope. The number, the CVC and the billing
        -- address are not here and never arrive (CLAUDE.md, Money).
        brand                    text,
        last4                    char(4),
        exp_month                smallint,
        exp_year                 smallint,
        is_default               boolean     NOT NULL DEFAULT false,
        created_at               timestamptz NOT NULL DEFAULT now(),
        CONSTRAINT payment_methods_last4_check CHECK (last4 IS NULL OR last4 ~ '^[0-9]{4}$'),
        CONSTRAINT payment_methods_exp_month_check
          CHECK (exp_month IS NULL OR (exp_month BETWEEN 1 AND 12)),
        CONSTRAINT payment_methods_exp_year_check
          CHECK (exp_year IS NULL OR (exp_year BETWEEN 2000 AND 2100))
      )
    `);
    await queryRunner.query(
      `CREATE INDEX payment_methods_user_idx ON payment_methods (user_id, created_at DESC)`,
    );
    /** Property 6: one default per account, enforced rather than assumed. */
    await queryRunner.query(
      `CREATE UNIQUE INDEX payment_methods_one_default
         ON payment_methods (user_id) WHERE is_default`,
    );

    /* ------------------------------------------------ billing_subscriptions */

    await queryRunner.query(`
      CREATE TABLE billing_subscriptions (
        id                     uuid        PRIMARY KEY DEFAULT gen_random_uuid(),
        user_id                uuid        NOT NULL,
        plan_id                uuid        NOT NULL REFERENCES plans (id) ON DELETE RESTRICT,
        status                 text        NOT NULL,
        stripe_subscription_id text        UNIQUE,
        stripe_customer_id     text,
        current_period_start   timestamptz,
        current_period_end     timestamptz,
        trial_ends_at          timestamptz,
        grace_ends_at          timestamptz,
        cancel_at_period_end   boolean     NOT NULL DEFAULT false,
        cancel_reason          text,
        cancel_comment         text,
        cancelled_at           timestamptz,
        snoozed_until          timestamptz,
        coupon_id              uuid,
        dunning_attempt        int         NOT NULL DEFAULT 0,
        next_retry_at          timestamptz,
        currency               char(3)     NOT NULL,
        created_at             timestamptz NOT NULL DEFAULT now(),
        updated_at             timestamptz NOT NULL DEFAULT now(),
        CONSTRAINT billing_subscriptions_status_check
          CHECK (status IN (${list(SUBSCRIPTION_STATUSES)})),
        CONSTRAINT billing_subscriptions_reason_check
          CHECK (cancel_reason IS NULL OR cancel_reason IN (${list(SUBSCRIPTION_CANCEL_REASONS)})),
        -- A cancellation has a reason and a time, or it has not happened. An
        -- equality, so "cancelled with no reason" is not expressible — that is
        -- PLAN-3's "cancellation reasons" made a database rule rather than a
        -- form's memory.
        CONSTRAINT billing_subscriptions_cancel_check
          CHECK ((cancelled_at IS NULL) = (cancel_reason IS NULL)),
        CONSTRAINT billing_subscriptions_dunning_check CHECK (dunning_attempt >= 0),
        CONSTRAINT billing_subscriptions_period_check
          CHECK (current_period_start IS NULL OR current_period_end IS NULL
                 OR current_period_end > current_period_start),
        CONSTRAINT billing_subscriptions_currency_check CHECK (currency ~ '^[A-Z]{3}$')
      )
    `);
    /*
     * Property 6, third part. One live commerce-side subscription per account
     * per plan, mirroring the partial unique index `user_subscriptions` carries
     * over the entitling statuses. Without it a double-submitted checkout makes
     * two Stripe subscriptions and charges twice.
     */
    await queryRunner.query(
      `CREATE UNIQUE INDEX billing_subscriptions_live_unique
         ON billing_subscriptions (user_id, plan_id)
         WHERE status IN ('trialing', 'active', 'grace', 'past_due')`,
    );
    await queryRunner.query(
      `CREATE INDEX billing_subscriptions_user_idx
         ON billing_subscriptions (user_id, created_at DESC)`,
    );
    /** The dunning sweep's only read: what is due a retry. */
    await queryRunner.query(
      `CREATE INDEX billing_subscriptions_retry_idx
         ON billing_subscriptions (next_retry_at)
         WHERE next_retry_at IS NOT NULL`,
    );

    /* -------------------------------------------------------------- invoices */

    await queryRunner.query(`
      CREATE TABLE invoices (
        id                uuid        PRIMARY KEY DEFAULT gen_random_uuid(),
        -- Nullable, and that is AUTH-6 rather than an oversight: an invoice is a
        -- tax record kept under a legal obligation, so an erasure *detaches* it
        -- from the person rather than destroying it. See
        -- CommerceDataRightsContributor, which says the same about transactions.
        user_id           uuid,
        stripe_invoice_id text        NOT NULL UNIQUE,
        number            text,
        status            text        NOT NULL,
        amount_due        bigint      NOT NULL DEFAULT 0,
        amount_paid       bigint      NOT NULL DEFAULT 0,
        tax_amount        bigint      NOT NULL DEFAULT 0,
        credit_amount     bigint      NOT NULL DEFAULT 0,
        currency          char(3)     NOT NULL,
        period_start      timestamptz,
        period_end        timestamptz,
        -- The archived copy in the private bucket; NULL until the worker has
        -- fetched it. JEIGER archives Stripe's document rather than rendering
        -- one — see invoice-pdf.processor.ts.
        pdf_object_key    text,
        created_at        timestamptz NOT NULL DEFAULT now(),
        updated_at        timestamptz NOT NULL DEFAULT now(),
        CONSTRAINT invoices_status_check CHECK (status IN (${list(INVOICE_STATUSES)})),
        CONSTRAINT invoices_amounts_check
          CHECK (amount_due >= 0 AND amount_paid >= 0 AND tax_amount >= 0 AND credit_amount >= 0),
        CONSTRAINT invoices_currency_check CHECK (currency ~ '^[A-Z]{3}$')
      )
    `);
    await queryRunner.query(
      `CREATE INDEX invoices_user_idx ON invoices (user_id, created_at DESC)`,
    );
    /** What the PDF worker sweeps: paid invoices with nothing archived yet. */
    await queryRunner.query(
      `CREATE INDEX invoices_unarchived_idx ON invoices (created_at)
         WHERE pdf_object_key IS NULL AND status = 'paid'`,
    );

    /* --------------------------------------------------------------- coupons */

    await queryRunner.query(`
      CREATE TABLE coupons (
        id                  uuid        PRIMARY KEY DEFAULT gen_random_uuid(),
        -- Stored upper-cased, so welcome and WELCOME are one coupon rather
        -- than two an administrator did not realise they had created.
        code                text        NOT NULL UNIQUE,
        name                text        NOT NULL,
        kind                text        NOT NULL,
        value               int         NOT NULL,
        currency            char(3),
        duration            text        NOT NULL,
        duration_in_periods int,
        max_redemptions     int,
        redeemed_count      int         NOT NULL DEFAULT 0,
        expires_at          timestamptz,
        plan_ids            uuid[]      NOT NULL DEFAULT '{}',
        countries           char(2)[]   NOT NULL DEFAULT '{}',
        active              boolean     NOT NULL DEFAULT true,
        stripe_coupon_id    text,
        updated_by          uuid,
        created_at          timestamptz NOT NULL DEFAULT now(),
        updated_at          timestamptz NOT NULL DEFAULT now(),
        CONSTRAINT coupons_code_check CHECK (code ~ '^[A-Z0-9_-]{3,64}$'),
        CONSTRAINT coupons_kind_check CHECK (kind IN (${list(COUPON_KINDS)})),
        CONSTRAINT coupons_duration_check CHECK (duration IN (${list(COUPON_DURATIONS)})),
        CONSTRAINT coupons_value_check CHECK (value > 0 AND value <= 1000000),
        -- A percentage cannot exceed 100%; an amount has a currency and a
        -- percentage does not. Both as equalities.
        CONSTRAINT coupons_pct_check CHECK (kind <> 'pct' OR value <= 10000),
        CONSTRAINT coupons_currency_pairing_check CHECK ((kind = 'fixed') = (currency IS NOT NULL)),
        CONSTRAINT coupons_periods_check
          CHECK ((duration = 'repeating') = (duration_in_periods IS NOT NULL)),
        CONSTRAINT coupons_redemptions_check
          CHECK (redeemed_count >= 0 AND (max_redemptions IS NULL OR max_redemptions > 0)),
        CONSTRAINT coupons_currency_check CHECK (currency IS NULL OR currency ~ '^[A-Z]{3}$')
      )
    `);

    await queryRunner.query(`
      CREATE TABLE coupon_redemptions (
        id                      uuid        PRIMARY KEY DEFAULT gen_random_uuid(),
        coupon_id               uuid        NOT NULL REFERENCES coupons (id) ON DELETE CASCADE,
        user_id                 uuid        NOT NULL,
        billing_subscription_id uuid        REFERENCES billing_subscriptions (id) ON DELETE SET NULL,
        redeemed_at             timestamptz NOT NULL DEFAULT now()
      )
    `);
    /** Property 7. */
    await queryRunner.query(
      `CREATE UNIQUE INDEX coupon_redemptions_once
         ON coupon_redemptions (coupon_id, user_id)`,
    );

    /* ------------------------------------------------------- payout_accounts */

    await queryRunner.query(`
      CREATE TABLE payout_accounts (
        id                uuid        PRIMARY KEY DEFAULT gen_random_uuid(),
        owner_type        text        NOT NULL,
        owner_id          uuid        NOT NULL,
        stripe_account_id text        NOT NULL UNIQUE,
        country           char(2)     NOT NULL,
        default_currency  char(3),
        status            text        NOT NULL DEFAULT 'pending',
        charges_enabled   boolean     NOT NULL DEFAULT false,
        payouts_enabled   boolean     NOT NULL DEFAULT false,
        details_submitted boolean     NOT NULL DEFAULT false,
        -- Stripe's requirements.currently_due, so the dashboard can say what
        -- is still missing instead of "restricted".
        currently_due     text[]      NOT NULL DEFAULT '{}',
        disabled_at       timestamptz,
        created_at        timestamptz NOT NULL DEFAULT now(),
        updated_at        timestamptz NOT NULL DEFAULT now(),
        CONSTRAINT payout_accounts_owner_check CHECK (owner_type IN (${list(PAYOUT_ACCOUNT_OWNERS)})),
        CONSTRAINT payout_accounts_status_check
          CHECK (status IN (${list(CONNECT_ACCOUNT_STATUSES)})),
        CONSTRAINT payout_accounts_country_check CHECK (country ~ '^[A-Z]{2}$'),
        CONSTRAINT payout_accounts_currency_check
          CHECK (default_currency IS NULL OR default_currency ~ '^[A-Z]{3}$')
      )
    `);
    /** Property 6, first part: one live account per business or organizer. */
    await queryRunner.query(
      `CREATE UNIQUE INDEX payout_accounts_one_live
         ON payout_accounts (owner_type, owner_id)
         WHERE disabled_at IS NULL`,
    );

    /* --------------------------------------------------------------- payouts */

    await queryRunner.query(`
      CREATE TABLE payouts (
        id                uuid        PRIMARY KEY DEFAULT gen_random_uuid(),
        payout_account_id uuid        NOT NULL REFERENCES payout_accounts (id) ON DELETE CASCADE,
        stripe_payout_id  text        NOT NULL UNIQUE,
        amount            bigint      NOT NULL,
        currency          char(3)     NOT NULL,
        status            text        NOT NULL,
        arrival_date      timestamptz,
        failure_code      text,
        created_at        timestamptz NOT NULL DEFAULT now(),
        updated_at        timestamptz NOT NULL DEFAULT now(),
        CONSTRAINT payouts_status_check CHECK (status IN (${list(PAYOUT_STATUSES)})),
        CONSTRAINT payouts_amount_check CHECK (amount >= 0),
        CONSTRAINT payouts_currency_check CHECK (currency ~ '^[A-Z]{3}$')
      )
    `);
    await queryRunner.query(
      `CREATE INDEX payouts_account_idx ON payouts (payout_account_id, created_at DESC)`,
    );

    /* -------------------------------------------------------------- disputes */

    await queryRunner.query(`
      CREATE TABLE disputes (
        id                uuid        PRIMARY KEY DEFAULT gen_random_uuid(),
        -- Nullable on purpose: a dispute can arrive for a charge JEIGER has no
        -- ledger row for (a test charge, a charge made before a migration). A
        -- NOT NULL here would make the webhook fail and Stripe retry for ever;
        -- the reconciliation report counts these instead.
        transaction_id    uuid        REFERENCES transactions (id) ON DELETE SET NULL,
        stripe_dispute_id text        NOT NULL UNIQUE,
        amount            bigint      NOT NULL,
        currency          char(3)     NOT NULL,
        reason            text        NOT NULL,
        status            text        NOT NULL,
        evidence_due_at   timestamptz,
        created_at        timestamptz NOT NULL DEFAULT now(),
        updated_at        timestamptz NOT NULL DEFAULT now(),
        CONSTRAINT disputes_status_check CHECK (status IN (${list(DISPUTE_STATUSES)})),
        CONSTRAINT disputes_amount_check CHECK (amount >= 0),
        CONSTRAINT disputes_currency_check CHECK (currency ~ '^[A-Z]{3}$')
      )
    `);
    await queryRunner.query(`CREATE INDEX disputes_open_idx ON disputes (created_at DESC)`);

    /* -------------------------------------------------------- webhook_events */

    await queryRunner.query(`
      CREATE TABLE webhook_events (
        id           uuid        PRIMARY KEY DEFAULT gen_random_uuid(),
        provider     text        NOT NULL,
        -- The provider's own event id. Property 5 hangs on this column.
        event_id     text        NOT NULL,
        type         text        NOT NULL,
        -- The verified payload, kept so a handler can be re-run against exactly
        -- what arrived. It contains no card data — Stripe never sends one — and
        -- it is served only to permission.finance.manage.
        payload_json jsonb       NOT NULL,
        status       text        NOT NULL DEFAULT 'received',
        attempts     int         NOT NULL DEFAULT 0,
        error        text,
        received_at  timestamptz NOT NULL DEFAULT now(),
        processed_at timestamptz,
        CONSTRAINT webhook_events_provider_check CHECK (provider IN (${list(WEBHOOK_PROVIDERS)})),
        CONSTRAINT webhook_events_status_check CHECK (status IN (${list(WEBHOOK_STATUSES)})),
        CONSTRAINT webhook_events_attempts_check CHECK (attempts >= 0)
      )
    `);
    /** Property 5. */
    await queryRunner.query(
      `CREATE UNIQUE INDEX webhook_events_delivery_unique ON webhook_events (provider, event_id)`,
    );
    /** The console's log view, and the reconciliation report's failure count. */
    await queryRunner.query(
      `CREATE INDEX webhook_events_recent_idx ON webhook_events (received_at DESC)`,
    );
    await queryRunner.query(
      `CREATE INDEX webhook_events_failed_idx ON webhook_events (received_at DESC)
         WHERE status = 'failed'`,
    );
    /** Feature map §28's "fraud alerts" — a read model over the Radar families. */
    await queryRunner.query(
      `CREATE INDEX webhook_events_type_idx ON webhook_events (type, received_at DESC)`,
    );
  }

  async down(queryRunner: QueryRunner): Promise<void> {
    // Reverse creation order, so every foreign key has already gone when its
    // target is dropped. Triggers go with their table; the three functions are
    // the only objects that would survive a `DROP TABLE`.
    await queryRunner.query(`DROP TABLE webhook_events`);
    await queryRunner.query(`DROP TABLE disputes`);
    await queryRunner.query(`DROP TABLE payouts`);
    await queryRunner.query(`DROP TABLE payout_accounts`);
    await queryRunner.query(`DROP TABLE coupon_redemptions`);
    await queryRunner.query(`DROP TABLE coupons`);
    await queryRunner.query(`DROP TABLE invoices`);
    await queryRunner.query(`DROP TABLE billing_subscriptions`);
    await queryRunner.query(`DROP TABLE payment_methods`);
    await queryRunner.query(`DROP TABLE billing_profiles`);
    await queryRunner.query(`DROP TABLE transactions`);
    await queryRunner.query(`DROP FUNCTION transactions_refund_within_parent()`);
    await queryRunner.query(`DROP FUNCTION transactions_no_truncate()`);
    await queryRunner.query(`DROP FUNCTION transactions_money_immutable()`);
    await queryRunner.query(`DROP TABLE fee_schedule`);
  }
}
