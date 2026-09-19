/**
 * Copy for P80's Request-a-Quote and appointment notices (`SVC-1`).
 *
 * The P76 arrangement: `insertTemplateDefaults` first, so a database seeded
 * before the four new keys existed gets their rows; then
 * `fillTemplatePlaceholders`, which fills **untouched** rows only — the two
 * keys P09 catalogued as placeholders (`business.lead`, `business.quote_reply`)
 * get their copy, and a row an administrator already wrote keeps it. Its own
 * migration so a services-only integration suite can apply the services tables
 * without the notification tables. Not reversed in `down`: the copy stays.
 */

import type { MigrationInterface, QueryRunner } from 'typeorm';

import {
  fillTemplatePlaceholders,
  insertTemplateDefaults,
} from '../modules/notification/seed/notification-template-defaults.js';

export const P80_TEMPLATE_KEYS = [
  'business.lead',
  'business.quote_reply',
  'business.quote_received',
  'business.lead_update',
  'business.appointment_requested',
  'business.appointment_update',
] as const;

export class ServicesNotificationCopy1789006120000 implements MigrationInterface {
  name = 'ServicesNotificationCopy1789006120000';

  async up(queryRunner: QueryRunner): Promise<void> {
    await insertTemplateDefaults(queryRunner);
    await fillTemplatePlaceholders(queryRunner, P80_TEMPLATE_KEYS);
  }

  async down(): Promise<void> {
    // The copy stays — see the header.
  }
}
