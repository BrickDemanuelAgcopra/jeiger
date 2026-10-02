/**
 * Copy for q1012's co-brand request (`ADS-3`): `business.co_brand_requested`.
 *
 * The P97b arrangement (`1789009010000-GuestManagerNotificationCopy`):
 * `insertTemplateDefaults` first, so a database seeded before the key existed
 * gets its row, then `fillTemplatePlaceholders`, which writes copy into
 * **untouched** rows only. Not reversed in `down`: the copy stays.
 */

import type { MigrationInterface, QueryRunner } from 'typeorm';

import {
  fillTemplatePlaceholders,
  insertTemplateDefaults,
} from '../modules/notification/seed/notification-template-defaults.js';

export const Q1012_TEMPLATE_KEYS = ['business.co_brand_requested'] as const;

export class CoBrandNotificationCopy1789010410000 implements MigrationInterface {
  name = 'CoBrandNotificationCopy1789010410000';

  async up(queryRunner: QueryRunner): Promise<void> {
    await insertTemplateDefaults(queryRunner);
    await fillTemplatePlaceholders(queryRunner, Q1012_TEMPLATE_KEYS);
  }

  async down(): Promise<void> {
    // The copy stays — see the header.
  }
}
