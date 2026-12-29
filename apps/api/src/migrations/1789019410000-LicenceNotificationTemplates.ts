/**
 * The two notices about a licence's expiry (TASK-327 · `PAGE-2`, `VER-2`):
 * `business.license_expiring` and `business.license_expired`. Seeded off and
 * empty, like every template: nothing is sent until an administrator writes
 * the copy and turns it on.
 */

import type { MigrationInterface, QueryRunner } from 'typeorm';

import { insertTemplateDefaults } from '../modules/notification/seed/notification-template-defaults.js';

// Nothing but the class is exported: TypeORM loads every exported function of
// a migration file as a migration.

export class LicenceNotificationTemplates1789019410000 implements MigrationInterface {
  name = 'LicenceNotificationTemplates1789019410000';

  async up(queryRunner: QueryRunner): Promise<void> {
    await insertTemplateDefaults(queryRunner);
  }

  async down(): Promise<void> {
    // Seeded rows are never reversed: the release before ignores them.
  }
}
