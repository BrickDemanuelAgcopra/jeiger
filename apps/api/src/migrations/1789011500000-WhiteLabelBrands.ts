/**
 * White-label brands and their domains — P107 · TASK-107a (`MON-4`; feature map
 * §39 "White-label / multi-brand deployments"; ADR-011).
 *
 * ## What one row is
 *
 * | table | what one row is |
 * |---|---|
 * | `brands` | one storefront over the shared core, run by a `brand`-kind partner; its slug is its `brand:<slug>` config scope |
 * | `brand_domains` | one hostname a brand claims, `pending` until its DNS TXT challenge is seen |
 *
 * ## What the database holds
 *
 * 1. **A slug is a config scope, so it never changes and is never reused**: the
 *    shape is the `BrandIdSchema` CHECK, `UNIQUE (slug)` covers retired brands
 *    too, and `brands_guard` refuses a changed slug and any change to a retired
 *    brand.
 * 2. **A brand taken down says why** (`brands_down_has_reason`).
 * 3. **A hostname is one brand's** — `UNIQUE (hostname)`, in its one stored
 *    form (the `normalizeBrandHostname` shape as a CHECK) — and a verified one
 *    says when it was verified. Removing a domain deletes its row, so the name
 *    can be claimed again.
 * 4. The operator is a `partners` row (ADR-164): inside the module, so a
 *    foreign key.
 *
 * No account id is stored on either table — who registered or changed what is
 * `admin_audit`'s — so there is nothing for an erasure to detach.
 */

import type { MigrationInterface, QueryRunner } from 'typeorm';
import { BRAND_DOMAIN_STATES, BRAND_STATES } from '@jeiger/contracts';

/** `'a', 'b'` — written from the catalogue, never by hand. */
const list = (values: readonly string[]): string => values.map((value) => `'${value}'`).join(', ');

const LABEL = '[a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?';

export class WhiteLabelBrands1789011500000 implements MigrationInterface {
  name = 'WhiteLabelBrands1789011500000';

  async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`
      CREATE TABLE brands (
        id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
        slug text NOT NULL,
        name text NOT NULL CHECK (char_length(name) BETWEEN 1 AND 120),
        state text NOT NULL DEFAULT 'draft',
        state_reason text CHECK (state_reason IS NULL OR char_length(state_reason) BETWEEN 1 AND 1000),
        operator_partner_id uuid NOT NULL REFERENCES partners (id),
        default_country char(2) NOT NULL CHECK (default_country ~ '^[A-Z]{2}$'),
        created_at timestamptz NOT NULL DEFAULT now(),
        updated_at timestamptz NOT NULL DEFAULT now(),
        CONSTRAINT brands_slug_unique UNIQUE (slug),
        CONSTRAINT brands_slug_shape
          CHECK (char_length(slug) BETWEEN 1 AND 64 AND slug ~ '^[a-z0-9][a-z0-9-]*$'),
        CONSTRAINT brands_state_check CHECK (state IN (${list(BRAND_STATES)})),
        CONSTRAINT brands_down_has_reason
          CHECK (state NOT IN ('suspended', 'retired') OR state_reason IS NOT NULL)
      )
    `);
    await queryRunner.query(`CREATE INDEX brands_newest ON brands (created_at DESC, id DESC)`);
    await queryRunner.query(`CREATE INDEX brands_operator ON brands (operator_partner_id)`);
    await queryRunner.query(`
      CREATE FUNCTION brands_guard() RETURNS trigger LANGUAGE plpgsql AS $$
      BEGIN
        IF NEW.slug <> OLD.slug THEN
          RAISE EXCEPTION 'brands.slug is a config scope and never changes';
        END IF;
        IF OLD.state = 'retired' THEN
          RAISE EXCEPTION 'a retired brand never changes';
        END IF;
        RETURN NEW;
      END
      $$
    `);
    await queryRunner.query(`
      CREATE TRIGGER brands_guard BEFORE UPDATE ON brands
      FOR EACH ROW EXECUTE FUNCTION brands_guard()
    `);

    await queryRunner.query(`
      CREATE TABLE brand_domains (
        id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
        brand_id uuid NOT NULL REFERENCES brands (id),
        hostname text NOT NULL,
        state text NOT NULL DEFAULT 'pending',
        token text NOT NULL CHECK (token ~ '^[A-Za-z0-9_-]{20,100}$'),
        verified_at timestamptz,
        created_at timestamptz NOT NULL DEFAULT now(),
        CONSTRAINT brand_domains_hostname_unique UNIQUE (hostname),
        CONSTRAINT brand_domains_hostname_shape CHECK (
          char_length(hostname) <= 253
          AND hostname ~ '^(${LABEL}\\.)+${LABEL}$'
          AND hostname !~ '^[0-9.]+$'
        ),
        CONSTRAINT brand_domains_state_check CHECK (state IN (${list(BRAND_DOMAIN_STATES)})),
        CONSTRAINT brand_domains_verified_has_instant
          CHECK (state <> 'verified' OR verified_at IS NOT NULL)
      )
    `);
    await queryRunner.query(`CREATE INDEX brand_domains_brand ON brand_domains (brand_id)`);
  }

  async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`DROP TABLE IF EXISTS brand_domains`);
    await queryRunner.query(`DROP TABLE IF EXISTS brands`);
    await queryRunner.query(`DROP FUNCTION IF EXISTS brands_guard()`);
  }
}
