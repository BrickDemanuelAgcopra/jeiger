/**
 * Copy for P97b's two Guest Manager texts (`RST-2`): `business.guest_text` (a
 * text the front of house typed) and `business.to_go_ready` (a to-go order is
 * ready). SMS only.
 *
 * The P81 arrangement (`1789006210000-RestaurantNotificationCopy`):
 * `insertTemplateDefaults` first, so a database seeded before the two keys
 * existed gets their rows, then `fillTemplatePlaceholders`, which writes copy
 * into **untouched** rows only. Its own migration so the restaurant
 * integration suite can apply the suite's tables without the notification
 * tables. Not reversed in `down`: the copy stays.
 */

import type { MigrationInterface, QueryRunner } from 'typeorm';

import {
  fillTemplatePlaceholders,
  insertTemplateDefaults,
} from '../modules/notification/seed/notification-template-defaults.js';

export const P97B_TEMPLATE_KEYS = ['business.guest_text', 'business.to_go_ready'] as const;

export class GuestManagerNotificationCopy1789009010000 implements MigrationInterface {
  name = 'GuestManagerNotificationCopy1789009010000';

  async up(queryRunner: QueryRunner): Promise<void> {
    await insertTemplateDefaults(queryRunner);
    await fillTemplatePlaceholders(queryRunner, P97B_TEMPLATE_KEYS);
  }

  async down(): Promise<void> {
    // The copy stays — see the header.
  }
}
