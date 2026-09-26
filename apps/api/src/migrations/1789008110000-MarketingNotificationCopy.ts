/**
 * P90d · the `marketing.campaign` template's rows and copy (`MARKETING_COPY`),
 * in its own file beside the table's migration for the reason P67 gives: a
 * module-only integration suite applies the notification tables without the
 * campaign tables, and the other way round.
 */

import type { MigrationInterface, QueryRunner } from 'typeorm';

import {
  fillTemplatePlaceholders,
  insertTemplateDefaults,
} from '../modules/notification/seed/notification-template-defaults.js';

export const P90D_TEMPLATE_KEYS = ['marketing.campaign'] as const;

export class MarketingNotificationCopy1789008110000 implements MigrationInterface {
  name = 'MarketingNotificationCopy1789008110000';

  async up(queryRunner: QueryRunner): Promise<void> {
    await insertTemplateDefaults(queryRunner);
    await fillTemplatePlaceholders(queryRunner, P90D_TEMPLATE_KEYS);
  }

  async down(): Promise<void> {
    // The copy stays: an administrator may have edited it since.
  }
}
