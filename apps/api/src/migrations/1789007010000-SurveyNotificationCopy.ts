/**
 * Copy for P85d's guest experience survey (`REV-3`).
 *
 * The P81 arrangement, for the same two reasons: `insertTemplateDefaults`
 * first, so a database seeded before `business.guest_survey` existed gets its
 * two rows; then `fillTemplatePlaceholders`, which fills **untouched** rows
 * only, so a row an administrator has already written keeps what they wrote.
 * Its own file beside the table's, so a restaurant-only integration suite can
 * apply the survey tables without the notification tables. Not reversed in
 * `down`: the copy stays.
 */

import type { MigrationInterface, QueryRunner } from 'typeorm';

import {
  fillTemplatePlaceholders,
  insertTemplateDefaults,
} from '../modules/notification/seed/notification-template-defaults.js';

export const P85D_TEMPLATE_KEYS = ['business.guest_survey'] as const;

export class SurveyNotificationCopy1789007010000 implements MigrationInterface {
  name = 'SurveyNotificationCopy1789007010000';

  async up(queryRunner: QueryRunner): Promise<void> {
    await insertTemplateDefaults(queryRunner);
    await fillTemplatePlaceholders(queryRunner, P85D_TEMPLATE_KEYS);
  }

  async down(): Promise<void> {
    // The copy stays — see the header.
  }
}
