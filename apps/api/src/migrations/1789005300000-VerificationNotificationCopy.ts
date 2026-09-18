/**
 * Copy for P70's four verification notices (`VER-1`; feature map §30):
 * `dating.verification_approved`, `dating.verification_rejected`,
 * `dating.reverify_required` and `dating.verification_request`.
 *
 * The P68/P69 arrangement: `insertTemplateDefaults` first, so a database
 * seeded before the keys existed gets their rows (off and empty); then
 * `fillTemplatePlaceholders`, which fills **untouched** rows only, so an
 * administrator's edit survives. Its own migration so a trust-only
 * integration suite can apply the tables without the notification tables.
 * Not reversed in `down`: the copy stays.
 */

import type { MigrationInterface, QueryRunner } from 'typeorm';

import {
  fillTemplatePlaceholders,
  insertTemplateDefaults,
} from '../modules/notification/seed/notification-template-defaults.js';

export const P70_TEMPLATE_KEYS = [
  'dating.verification_approved',
  'dating.verification_rejected',
  'dating.reverify_required',
  'dating.verification_request',
] as const;

export class VerificationNotificationCopy1789005300000 implements MigrationInterface {
  name = 'VerificationNotificationCopy1789005300000';

  async up(queryRunner: QueryRunner): Promise<void> {
    await insertTemplateDefaults(queryRunner);
    await fillTemplatePlaceholders(queryRunner, P70_TEMPLATE_KEYS);
  }

  async down(): Promise<void> {
    // The copy stays — see the header.
  }
}
