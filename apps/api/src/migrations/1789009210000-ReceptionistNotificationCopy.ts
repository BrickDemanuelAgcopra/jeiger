/**
 * Copy for P99a's two AI receptionist notices (`AIP-1`):
 * `business.receptionist_link` (SMS) and `business.receptionist_message`
 * (email, push, inbox).
 *
 * The P97b arrangement (`1789009010000-GuestManagerNotificationCopy`):
 * `insertTemplateDefaults` first, so a database seeded before the two keys
 * existed gets their rows, then `fillTemplatePlaceholders`, which writes copy
 * into **untouched** rows only. Not reversed in `down`: the copy stays.
 */

import type { MigrationInterface, QueryRunner } from 'typeorm';

import {
  fillTemplatePlaceholders,
  insertTemplateDefaults,
} from '../modules/notification/seed/notification-template-defaults.js';

export const P99A_TEMPLATE_KEYS = [
  'business.receptionist_link',
  'business.receptionist_message',
] as const;

export class ReceptionistNotificationCopy1789009210000 implements MigrationInterface {
  name = 'ReceptionistNotificationCopy1789009210000';

  async up(queryRunner: QueryRunner): Promise<void> {
    await insertTemplateDefaults(queryRunner);
    await fillTemplatePlaceholders(queryRunner, P99A_TEMPLATE_KEYS);
  }

  async down(): Promise<void> {
    // The copy stays — see the header.
  }
}
