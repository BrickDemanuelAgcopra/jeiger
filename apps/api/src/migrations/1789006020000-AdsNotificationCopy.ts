/**
 * Copy for P79's two advertising notices (`ADS-1`, `ADS-2`):
 * `business.ad_reviewed` and `business.ad_payment_failed`.
 *
 * The P76 arrangement: `insertTemplateDefaults` first, so a database seeded
 * before these keys existed gets their rows; then `fillTemplatePlaceholders`,
 * which fills **untouched** rows only. Its own migration so an ads-only
 * integration suite can apply the ads tables without the notification tables.
 * Not reversed in `down`: the copy stays.
 */

import type { MigrationInterface, QueryRunner } from 'typeorm';

import {
  fillTemplatePlaceholders,
  insertTemplateDefaults,
} from '../modules/notification/seed/notification-template-defaults.js';

export const P79_TEMPLATE_KEYS = ['business.ad_reviewed', 'business.ad_payment_failed'] as const;

export class AdsNotificationCopy1789006020000 implements MigrationInterface {
  name = 'AdsNotificationCopy1789006020000';

  async up(queryRunner: QueryRunner): Promise<void> {
    await insertTemplateDefaults(queryRunner);
    await fillTemplatePlaceholders(queryRunner, P79_TEMPLATE_KEYS);
  }

  async down(): Promise<void> {
    // The copy stays — see the header.
  }
}
