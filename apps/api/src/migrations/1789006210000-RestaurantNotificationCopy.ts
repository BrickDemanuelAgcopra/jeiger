/**
 * Copy for P81's reservation and waitlist notices (`RST-1`).
 *
 * The P76 arrangement: `insertTemplateDefaults` first, so a database seeded
 * before the three new keys existed gets their rows; then
 * `fillTemplatePlaceholders`, which fills **untouched** rows only — the four
 * keys P09 catalogued as placeholders get their copy, and a row an
 * administrator already wrote keeps it. Its own migration so a
 * restaurant-only integration suite can apply the suite's tables without the
 * notification tables. Not reversed in `down`: the copy stays.
 */

import type { MigrationInterface, QueryRunner } from 'typeorm';

import {
  fillTemplatePlaceholders,
  insertTemplateDefaults,
} from '../modules/notification/seed/notification-template-defaults.js';

export const P81_TEMPLATE_KEYS = [
  'business.reservation_confirmed',
  'business.reservation_reminder',
  'business.reservation_update',
  'business.waitlist_joined',
  'business.waitlist_ready',
  'business.table_ready',
  'business.waitlist_update',
] as const;

export class RestaurantNotificationCopy1789006210000 implements MigrationInterface {
  name = 'RestaurantNotificationCopy1789006210000';

  async up(queryRunner: QueryRunner): Promise<void> {
    await insertTemplateDefaults(queryRunner);
    await fillTemplatePlaceholders(queryRunner, P81_TEMPLATE_KEYS);
  }

  async down(): Promise<void> {
    // The copy stays — see the header.
  }
}
