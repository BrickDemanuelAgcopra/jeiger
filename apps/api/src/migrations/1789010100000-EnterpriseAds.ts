/**
 * Enterprise ads: an organization as an advertiser, under a contract with its
 * own invoicing terms (P101c · `ADS-3`, `ADS-1`; feature map §26 row 4, §39;
 * PDD §5.2, §13; ADR-143).
 *
 * - **`ad_contracts`** — one organization's enterprise contract: offered by an
 *   administrator, accepted by the organization's billing member, ended by an
 *   administrator or by its term. One open (offered or active) contract per
 *   organization (q976). `billing_status` sits beside `status` so an unpaid
 *   invoice and an ended contract are lifted separately (the P91b shape).
 * - **`ad_contract_lines`** — what it sells: a product, its pricing, the price,
 *   the daily cap of a metered line, the locations it covers. A placeholder
 *   product (display, video, CTV, audio) is refused here as well as in the
 *   schema, because a line is something that will be invoiced (q974).
 * - **`ad_contract_fees`** — a flat monthly line's month, billed once: the
 *   primary key is the idempotence `ad_daily_stats.invoice_id` gives metered
 *   spend.
 * - **`ad_campaigns`** gains its third owner, `organization_id`, beside the
 *   other two (at most one set — the P87a CHECK widened), and
 *   `contract_line_id` + `enterprise_product` for the new `enterprise` kind,
 *   which bids nothing and has no package: its price is the line's.
 * - **`ad_invoices`** gains `organization_id` (exactly one owner), the
 *   contract it was raised under, `due_at` (net terms) and `fees_minor` (the
 *   flat part of `amount_minor`).
 *
 * Backward-compatible with the release before it (`docs/RELEASE.md`): every
 * change is a nullable column, a table, or a CHECK value. That release reads
 * an organization's campaign as having no owner (`campaignOwnerOf`) and so
 * never serves it, and bills only `kind = 'auction'` rows of a business — so a
 * rollback stops enterprise serving and leaves contract spend unbilled until
 * the roll forward, never billed to somebody else.
 */

import {
  AD_CAMPAIGN_KINDS,
  AD_CONTRACT_BILLING_STATUSES,
  AD_CONTRACT_MAX_NET_DAYS,
  AD_CONTRACT_STATUSES,
  AD_ENTERPRISE_CAMPAIGN_PRODUCTS,
  AD_INVOICE_PERIODS,
  AD_PROMOTION_KINDS,
  AD_SUBJECT_TYPES,
  ENTERPRISE_PRICING_MODELS,
  SELLABLE_ENTERPRISE_PRODUCTS,
} from '@jeiger/contracts';
import type { MigrationInterface, QueryRunner } from 'typeorm';

const list = (values: readonly string[]): string => values.map((value) => `'${value}'`).join(', ');

export class EnterpriseAds1789010100000 implements MigrationInterface {
  name = 'EnterpriseAds1789010100000';

  async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`
      CREATE TABLE ad_contracts (
        id              uuid        PRIMARY KEY DEFAULT gen_random_uuid(),
        organization_id uuid        NOT NULL,
        status          text        NOT NULL DEFAULT 'offered',
        billing_status  text        NOT NULL DEFAULT 'active',
        currency        char(3)     NOT NULL,
        timezone        text        NOT NULL,
        invoice_period  text        NOT NULL,
        net_days        int         NOT NULL,
        starts_on       date        NOT NULL,
        ends_on         date,
        note            text,
        billing_user_id uuid,
        accepted_by     uuid,
        accepted_at     timestamptz,
        ended_by        uuid,
        ended_at        timestamptz,
        end_note        text,
        created_by      uuid,
        created_at      timestamptz NOT NULL DEFAULT now(),
        updated_at      timestamptz NOT NULL DEFAULT now(),
        CONSTRAINT ad_contracts_status_check CHECK (status IN (${list(AD_CONTRACT_STATUSES)})),
        CONSTRAINT ad_contracts_billing_status_check
          CHECK (billing_status IN (${list(AD_CONTRACT_BILLING_STATUSES)})),
        CONSTRAINT ad_contracts_period_check CHECK (invoice_period IN (${list(AD_INVOICE_PERIODS)})),
        CONSTRAINT ad_contracts_net_days_check
          CHECK (net_days BETWEEN 0 AND ${String(AD_CONTRACT_MAX_NET_DAYS)}),
        -- Whole months (q975): from a first of the month to a last.
        CONSTRAINT ad_contracts_term_check CHECK (
          extract(day FROM starts_on) = 1
          AND (ends_on IS NULL OR (ends_on > starts_on AND extract(day FROM ends_on + 1) = 1))
        ),
        CONSTRAINT ad_contracts_accepted_check
          CHECK (status <> 'active' OR accepted_at IS NOT NULL),
        CONSTRAINT ad_contracts_ended_check CHECK ((status = 'ended') = (ended_at IS NOT NULL)),
        CONSTRAINT ad_contracts_note_check
          CHECK ((note IS NULL OR length(note) <= 500) AND (end_note IS NULL OR length(end_note) <= 500))
      )
    `);
    // q976: one open contract per organization — the one its campaigns run under.
    await queryRunner.query(
      `CREATE UNIQUE INDEX ad_contracts_open_key ON ad_contracts (organization_id)
        WHERE status IN ('offered', 'active')`,
    );
    await queryRunner.query(
      `CREATE INDEX ad_contracts_organization_idx ON ad_contracts (organization_id, created_at DESC)`,
    );

    await queryRunner.query(`
      CREATE TABLE ad_contract_lines (
        id              uuid    PRIMARY KEY DEFAULT gen_random_uuid(),
        contract_id     uuid    NOT NULL REFERENCES ad_contracts (id) ON DELETE CASCADE,
        product         text    NOT NULL,
        pricing         text    NOT NULL,
        price_minor     bigint  NOT NULL,
        daily_cap_minor bigint,
        location_ids    uuid[]  NOT NULL DEFAULT '{}',
        CONSTRAINT ad_contract_lines_product_check
          CHECK (product IN (${list(SELLABLE_ENTERPRISE_PRODUCTS)})),
        CONSTRAINT ad_contract_lines_pricing_check
          CHECK (pricing IN (${list(ENTERPRISE_PRICING_MODELS)})),
        CONSTRAINT ad_contract_lines_price_check CHECK (price_minor > 0),
        CONSTRAINT ad_contract_lines_cap_check CHECK (
          (pricing = 'flat_monthly') = (daily_cap_minor IS NULL)
          AND (daily_cap_minor IS NULL OR daily_cap_minor > 0)
        ),
        CONSTRAINT ad_contract_lines_product_key UNIQUE (contract_id, product)
      )
    `);

    await queryRunner.query(`
      ALTER TABLE ad_campaigns
        ADD COLUMN organization_id uuid,
        ADD COLUMN contract_line_id uuid REFERENCES ad_contract_lines (id) ON DELETE RESTRICT,
        ADD COLUMN enterprise_product text
    `);
    await queryRunner.query(`
      ALTER TABLE ad_campaigns
        DROP CONSTRAINT ad_campaigns_kind_check,
        ADD CONSTRAINT ad_campaigns_kind_check CHECK (kind IN (${list(AD_CAMPAIGN_KINDS)})),
        DROP CONSTRAINT ad_campaigns_subject_type_check,
        ADD CONSTRAINT ad_campaigns_subject_type_check
          CHECK (subject_type IN (${list(AD_SUBJECT_TYPES)})),
        DROP CONSTRAINT ad_campaigns_owner_check,
        ADD CONSTRAINT ad_campaigns_owner_check CHECK (
          num_nonnulls(business_id, organizer_user_id, organization_id) <= 1
          AND (
            num_nonnulls(business_id, organizer_user_id, organization_id) = 1
            OR status = 'cancelled'
          )
        ),
        DROP CONSTRAINT ad_campaigns_shape_check,
        ADD CONSTRAINT ad_campaigns_shape_check CHECK (
          (kind = 'auction'
            AND bid_model IS NOT NULL AND bid_minor IS NOT NULL AND daily_budget_minor IS NOT NULL
            AND package_id IS NULL AND price_minor IS NULL AND duration_days IS NULL
            AND contract_line_id IS NULL)
          OR (kind IN (${list(AD_PROMOTION_KINDS)})
            AND bid_model IS NULL AND bid_minor IS NULL AND daily_budget_minor IS NULL
            AND package_id IS NOT NULL AND price_minor IS NOT NULL AND duration_days IS NOT NULL
            AND contract_line_id IS NULL)
          OR (kind = 'enterprise'
            AND bid_model IS NULL AND bid_minor IS NULL AND daily_budget_minor IS NULL
            AND monthly_budget_minor IS NULL
            AND package_id IS NULL AND price_minor IS NULL AND duration_days IS NULL
            AND contract_line_id IS NOT NULL)
        ),
        -- An organization buys under a contract, and only an organization does.
        ADD CONSTRAINT ad_campaigns_enterprise_check CHECK (
          (kind = 'enterprise') = (organization_id IS NOT NULL)
          AND (kind = 'enterprise') = (enterprise_product IS NOT NULL)
          AND (enterprise_product IS NULL
            OR enterprise_product IN (${list(AD_ENTERPRISE_CAMPAIGN_PRODUCTS)}))
          AND (subject_type <> 'organization' OR enterprise_product = 'showcase')
        )
    `);
    await queryRunner.query(
      `CREATE INDEX ad_campaigns_organization_idx
         ON ad_campaigns (organization_id, created_at DESC)
       WHERE organization_id IS NOT NULL`,
    );

    await queryRunner.query(`
      ALTER TABLE ad_invoices
        ALTER COLUMN business_id DROP NOT NULL,
        ADD COLUMN organization_id uuid,
        ADD COLUMN contract_id uuid REFERENCES ad_contracts (id) ON DELETE RESTRICT,
        ADD COLUMN due_at timestamptz,
        ADD COLUMN fees_minor bigint NOT NULL DEFAULT 0,
        ADD CONSTRAINT ad_invoices_owner_check CHECK (
          num_nonnulls(business_id, organization_id) = 1
          AND (organization_id IS NULL) = (contract_id IS NULL)
        ),
        ADD CONSTRAINT ad_invoices_fees_check CHECK (fees_minor >= 0 AND fees_minor <= amount_minor)
    `);
    await queryRunner.query(
      `CREATE INDEX ad_invoices_organization_idx
         ON ad_invoices (organization_id, created_at DESC)
       WHERE organization_id IS NOT NULL`,
    );
    // The net-terms charge run's read: raised, not yet charged, due.
    await queryRunner.query(
      `CREATE INDEX ad_invoices_due_idx ON ad_invoices (due_at)
        WHERE status = 'pending' AND transaction_id IS NULL AND due_at IS NOT NULL`,
    );

    await queryRunner.query(`
      CREATE TABLE ad_contract_fees (
        contract_line_id uuid    NOT NULL REFERENCES ad_contract_lines (id) ON DELETE RESTRICT,
        month            char(7) NOT NULL,
        amount_minor     bigint  NOT NULL,
        invoice_id       uuid    NOT NULL REFERENCES ad_invoices (id) ON DELETE RESTRICT,
        PRIMARY KEY (contract_line_id, month),
        CONSTRAINT ad_contract_fees_month_check CHECK (month ~ '^[0-9]{4}-(0[1-9]|1[0-2])$'),
        CONSTRAINT ad_contract_fees_amount_check CHECK (amount_minor > 0)
      )
    `);
  }

  async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`DROP TABLE IF EXISTS ad_contract_fees`);
    // An organization's invoices and campaigns are the rows that make the old
    // constraints impossible again, so they go with the feature (the P87a rule).
    await queryRunner.query(
      `UPDATE ad_daily_stats SET invoice_id = NULL
        WHERE invoice_id IN (SELECT id FROM ad_invoices WHERE organization_id IS NOT NULL)`,
    );
    await queryRunner.query(`DELETE FROM ad_invoices WHERE organization_id IS NOT NULL`);
    await queryRunner.query(`DROP INDEX IF EXISTS ad_invoices_due_idx`);
    await queryRunner.query(`DROP INDEX IF EXISTS ad_invoices_organization_idx`);
    await queryRunner.query(`
      ALTER TABLE ad_invoices
        DROP CONSTRAINT IF EXISTS ad_invoices_fees_check,
        DROP CONSTRAINT IF EXISTS ad_invoices_owner_check,
        DROP COLUMN fees_minor,
        DROP COLUMN due_at,
        DROP COLUMN contract_id,
        DROP COLUMN organization_id,
        ALTER COLUMN business_id SET NOT NULL
    `);
    await queryRunner.query(
      `DELETE FROM ad_daily_stats
        WHERE campaign_id IN (SELECT id FROM ad_campaigns WHERE organization_id IS NOT NULL)`,
    );
    await queryRunner.query(`DELETE FROM ad_campaigns WHERE organization_id IS NOT NULL`);
    await queryRunner.query(`DROP INDEX IF EXISTS ad_campaigns_organization_idx`);
    await queryRunner.query(`
      ALTER TABLE ad_campaigns
        DROP CONSTRAINT IF EXISTS ad_campaigns_enterprise_check,
        DROP CONSTRAINT ad_campaigns_shape_check,
        ADD CONSTRAINT ad_campaigns_shape_check CHECK (
          (kind = 'auction'
            AND bid_model IS NOT NULL AND bid_minor IS NOT NULL AND daily_budget_minor IS NOT NULL
            AND package_id IS NULL AND price_minor IS NULL AND duration_days IS NULL)
          OR (kind <> 'auction'
            AND bid_model IS NULL AND bid_minor IS NULL AND daily_budget_minor IS NULL
            AND package_id IS NOT NULL AND price_minor IS NOT NULL AND duration_days IS NOT NULL)
        ),
        DROP CONSTRAINT ad_campaigns_owner_check,
        ADD CONSTRAINT ad_campaigns_owner_check CHECK (
          NOT (business_id IS NOT NULL AND organizer_user_id IS NOT NULL)
          AND (business_id IS NOT NULL OR organizer_user_id IS NOT NULL OR status = 'cancelled')
        ),
        DROP COLUMN enterprise_product,
        DROP COLUMN contract_line_id,
        DROP COLUMN organization_id
    `);
    await queryRunner.query(`DROP TABLE IF EXISTS ad_contract_lines`);
    await queryRunner.query(`DROP TABLE IF EXISTS ad_contracts`);
  }
}
