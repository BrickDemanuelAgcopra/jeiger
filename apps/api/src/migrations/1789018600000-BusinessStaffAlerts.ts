/**
 * TASK-309 (`BIZ-14`, PRD §12 q1512): alerts to a business's members get their
 * copy.
 *
 * `insertTemplateDefaults` adds the three new keys; `fillTemplatePlaceholders`
 * gives `business.message` its first copy; `refreshSeededTemplateCopy` gives
 * `reviews_content.new_review` a link that opens. All leave a row an
 * administrator has saved alone.
 *
 * **Only templates nobody receives today.** A link's variable the sender does
 * not pass fails the whole send (the renderer is strict), and the release
 * before passes no `businessId`. For these keys that costs nothing: it sent
 * them to nobody. The lead, appointment, venue and theme alerts do arrive, so
 * their links change in the **next** release's migration, once the release a
 * rollback returns to passes the ids (TASK-309, step 2).
 *
 * Not reversed in `down`: the copy stays.
 */

import type { MigrationInterface, QueryRunner } from 'typeorm';

import {
  fillTemplatePlaceholders,
  insertTemplateDefaults,
  refreshSeededTemplateCopy,
} from '../modules/notification/seed/notification-template-defaults.js';

export class BusinessStaffAlerts1789018600000 implements MigrationInterface {
  name = 'BusinessStaffAlerts1789018600000';

  async up(queryRunner: QueryRunner): Promise<void> {
    await insertTemplateDefaults(queryRunner);
    await fillTemplatePlaceholders(queryRunner, ['business.message']);
    await refreshSeededTemplateCopy(queryRunner, ['reviews_content.new_review']);
  }

  async down(): Promise<void> {
    // The copy stays — see the header.
  }
}
