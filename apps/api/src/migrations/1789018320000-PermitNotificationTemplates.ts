/**
 * TASK-295 (`BIZ-12` D): the four permit notices — `business.permit_approved`,
 * `business.permit_rejected`, `business.permit_expiring` and
 * `business.permit_expired` — seeded by `insertTemplateDefaults` **off and
 * empty** (catalogue placeholders); their copy is written through
 * `/admin/notifications/templates`. A migration of its own, because the suites
 * that hand-list the product migrations build no notification tables.
 *
 * **Backward-compatible.** Template rows the release before neither reads nor
 * sends. `down` changes nothing: a seeded row is left for the release before to
 * ignore.
 */

import type { MigrationInterface, QueryRunner } from 'typeorm';

import { insertTemplateDefaults } from '../modules/notification/seed/notification-template-defaults.js';

// Nothing but the class is exported: TypeORM loads every exported function of
// a migration file as a migration.

export class PermitNotificationTemplates1789018320000 implements MigrationInterface {
  name = 'PermitNotificationTemplates1789018320000';

  async up(queryRunner: QueryRunner): Promise<void> {
    await insertTemplateDefaults(queryRunner);
  }

  async down(): Promise<void> {
    // Seeded rows are never reversed: the release before ignores them.
  }
}
