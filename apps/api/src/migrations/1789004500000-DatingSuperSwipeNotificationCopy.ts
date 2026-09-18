/**
 * Copy for `dating.superswipe_received` (P68 · `DATE-5`; feature map §32
 * "Dating: SuperSwipe received").
 *
 * Seeded as a placeholder (empty, disabled) by P09. `insertTemplateDefaults`
 * first, so a database seeded before the key existed gets its rows; then
 * `fillTemplatePlaceholders`, which fills **untouched** rows only, so an
 * administrator's edit survives (the P60/P67 arrangement). Its own migration
 * rather than part of `CreateDatingConsumables`, because it touches
 * `notification_templates` and a dating-only integration suite must be able
 * to apply the tables without the notification tables. Not reversed in
 * `down`: the copy stays.
 */

import type { MigrationInterface, QueryRunner } from 'typeorm';

import {
  fillTemplatePlaceholders,
  insertTemplateDefaults,
} from '../modules/notification/seed/notification-template-defaults.js';

export const P68_TEMPLATE_KEYS = ['dating.superswipe_received'] as const;

export class DatingSuperSwipeNotificationCopy1789004500000 implements MigrationInterface {
  name = 'DatingSuperSwipeNotificationCopy1789004500000';

  async up(queryRunner: QueryRunner): Promise<void> {
    await insertTemplateDefaults(queryRunner);
    await fillTemplatePlaceholders(queryRunner, P68_TEMPLATE_KEYS);
  }

  async down(): Promise<void> {
    // The copy stays — see the header.
  }
}
