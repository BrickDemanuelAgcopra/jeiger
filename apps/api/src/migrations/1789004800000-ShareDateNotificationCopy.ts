/**
 * Copy for `dating.share_date` and `dating.share_date_updated` (P69 ·
 * `DATE-6`; feature map §15 Share Date).
 *
 * The P68 arrangement: `insertTemplateDefaults` first, so a database seeded
 * before the keys existed gets their rows (off and empty); then
 * `fillTemplatePlaceholders`, which fills **untouched** rows only, so an
 * administrator's edit survives. Its own migration rather than part of
 * `CreateDateShares`, so a dating-only integration suite can apply the tables
 * without the notification tables. Not reversed in `down`: the copy stays.
 */

import type { MigrationInterface, QueryRunner } from 'typeorm';

import {
  fillTemplatePlaceholders,
  insertTemplateDefaults,
} from '../modules/notification/seed/notification-template-defaults.js';

export const P69_TEMPLATE_KEYS = ['dating.share_date', 'dating.share_date_updated'] as const;

export class ShareDateNotificationCopy1789004800000 implements MigrationInterface {
  name = 'ShareDateNotificationCopy1789004800000';

  async up(queryRunner: QueryRunner): Promise<void> {
    await insertTemplateDefaults(queryRunner);
    await fillTemplatePlaceholders(queryRunner, P69_TEMPLATE_KEYS);
  }

  async down(): Promise<void> {
    // The copy stays — see the header.
  }
}
