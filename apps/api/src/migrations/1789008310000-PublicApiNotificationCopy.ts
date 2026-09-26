/**
 * Copy for P91b's two public API notices (`MON-3`): `business.api_payment_failed`
 * and `business.api_usage_alert`.
 *
 * The P76 arrangement: `insertTemplateDefaults` first, so a database seeded
 * before these keys existed gets their rows; then `fillTemplatePlaceholders`,
 * which fills **untouched** rows only. Its own migration so a public-API-only
 * suite can apply the billing tables without the notification tables. Not
 * reversed in `down`: the copy stays.
 */

import type { MigrationInterface, QueryRunner } from 'typeorm';

import {
  fillTemplatePlaceholders,
  insertTemplateDefaults,
} from '../modules/notification/seed/notification-template-defaults.js';

export const P91B_TEMPLATE_KEYS = [
  'business.api_payment_failed',
  'business.api_usage_alert',
] as const;

export class PublicApiNotificationCopy1789008310000 implements MigrationInterface {
  name = 'PublicApiNotificationCopy1789008310000';

  async up(queryRunner: QueryRunner): Promise<void> {
    await insertTemplateDefaults(queryRunner);
    await fillTemplatePlaceholders(queryRunner, P91B_TEMPLATE_KEYS);
  }

  async down(): Promise<void> {
    // The copy stays — see the header.
  }
}
