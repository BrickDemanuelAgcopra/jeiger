/**
 * Copy for the three dating templates P67 fires (`DATE-4`; feature map §32
 * "Dating: new match, message, expiring match").
 *
 * `dating.new_match`, `dating.message` and `dating.match_expiring` were
 * seeded as placeholders (empty, disabled) by P09. `insertTemplateDefaults`
 * first, so a database seeded before the three keys existed gets their rows;
 * then `fillTemplatePlaceholders`, which fills **untouched** rows only, so an
 * administrator's edit survives (the P60 arrangement). Its own migration
 * rather than part of `CreateMatches`, because it touches
 * `notification_templates` and a dating-only integration suite must be able
 * to apply the table without the notification tables. Not reversed in
 * `down`: the copy stays.
 */

import type { MigrationInterface, QueryRunner } from 'typeorm';

import {
  fillTemplatePlaceholders,
  insertTemplateDefaults,
} from '../modules/notification/seed/notification-template-defaults.js';

export const P67_TEMPLATE_KEYS = [
  'dating.new_match',
  'dating.message',
  'dating.match_expiring',
] as const;

export class DatingMatchNotificationCopy1789004200000 implements MigrationInterface {
  name = 'DatingMatchNotificationCopy1789004200000';

  async up(queryRunner: QueryRunner): Promise<void> {
    await insertTemplateDefaults(queryRunner);
    await fillTemplatePlaceholders(queryRunner, P67_TEMPLATE_KEYS);
  }

  async down(): Promise<void> {
    // The copy stays — see the header.
  }
}
