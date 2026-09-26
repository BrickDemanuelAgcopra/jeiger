/**
 * TASK-092g · `MON-2`, `MON-5` — where a web subscription was sold, and the
 * "remove ads" prompt that sold it (feature map §39 "Pay-to-remove-ads
 * conversion … conversion analytics (ad impression → upgrade)"; ADR-126).
 *
 * `POST /me/subscriptions` has always accepted a `surface` and dropped it: the
 * first invoice arrives by webhook and every subscription charge was recorded
 * `system`. **`subscription_attributions`** keeps what the checkout knew — the
 * surface, and the claimed prompt's id, placement and serve instant — so the
 * first charge's ledger row carries them. One row per subscription, written
 * once, never edited: attribution is frozen like the ledger it feeds.
 *
 * Its own table rather than four columns on `billing_subscriptions`, which
 * nine integration suites map from a hand-listed subset of migrations; a table
 * read with SQL alone costs none of them anything (the P86c drift).
 */

import { AD_PLACEMENTS, COMMERCE_SURFACES } from '@jeiger/contracts';
import type { MigrationInterface, QueryRunner } from 'typeorm';

const list = (values: readonly string[]) => values.map((value) => `'${value}'`).join(', ');

export class SubscriptionAttribution1789008900000 implements MigrationInterface {
  name = 'SubscriptionAttribution1789008900000';

  async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`
      CREATE TABLE subscription_attributions (
        subscription_id uuid PRIMARY KEY
          REFERENCES billing_subscriptions (id) ON DELETE CASCADE,
        surface         text NOT NULL,
        ad_prompt_id    text,
        ad_placement    text,
        ad_served_at    timestamptz,
        created_at      timestamptz NOT NULL DEFAULT now(),
        CONSTRAINT subscription_attributions_surface_check
          CHECK (surface IN (${list(COMMERCE_SURFACES)})),
        CONSTRAINT subscription_attributions_ad_placement_check
          CHECK (ad_placement IN (${list(AD_PLACEMENTS)})),
        -- A prompt is its id, where it was drawn and when, or nothing.
        CONSTRAINT subscription_attributions_prompt_check
          CHECK ((ad_prompt_id IS NULL) = (ad_placement IS NULL)
             AND (ad_prompt_id IS NULL) = (ad_served_at IS NULL))
      )
    `);
    await queryRunner.query(`
      COMMENT ON TABLE subscription_attributions IS
        'TASK-092g: the surface a web subscription was sold on and the remove-ads prompt that sold it. Written once at checkout.'
    `);
  }

  async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`DROP TABLE IF EXISTS subscription_attributions`);
  }
}
