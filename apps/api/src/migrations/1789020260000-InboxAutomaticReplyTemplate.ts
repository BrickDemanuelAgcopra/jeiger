/**
 * The notice that tells a customer an automatic line was written into their
 * thread (TASK-332 · `INB-2`, PRD §12 q1520): `business.automatic_reply`, by
 * email and push. Seeded off and empty, like every template: nothing is sent
 * until an administrator writes the copy and turns it on.
 *
 * Its own file, apart from `InboxAutomationBookings`: that one touches the
 * inbox automation tables alone, so a suite over those tables applies it
 * without `notification_templates`.
 */

import type { MigrationInterface, QueryRunner } from 'typeorm';

import { insertTemplateDefaults } from '../modules/notification/seed/notification-template-defaults.js';

// Nothing but the class is exported: TypeORM loads every exported function of
// a migration file as a migration.

export class InboxAutomaticReplyTemplate1789020260000 implements MigrationInterface {
  name = 'InboxAutomaticReplyTemplate1789020260000';

  async up(queryRunner: QueryRunner): Promise<void> {
    await insertTemplateDefaults(queryRunner);
  }

  async down(): Promise<void> {
    // Seeded rows are never reversed: the release before ignores them.
  }
}
