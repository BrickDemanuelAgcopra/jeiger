/**
 * Owner, 2026-11-09 — every seeded email moves to the one branded frame
 * (`seed/email-frame.ts`): dark, the J icon and wordmark, the ember → UV strip,
 * an ember pill button and a code panel for one-time and gift codes.
 *
 * `refreshSeededTemplateCopy` replaces the **email** rows of every template
 * that ships email copy, and only while a row is still the seeder's own
 * (`version = 0`, no `updated_by`): an administrator's saved copy is never
 * overwritten, and push, inbox and SMS rows are not touched. The words and the
 * variables are unchanged — only the frame and the colours moved — so the
 * release before this one renders the new rows too, and a rollback needs
 * nothing undone.
 *
 * The key list is read from the seed rather than frozen: on a database migrated
 * later, refreshing a row to the copy that ships then is what
 * `fillTemplatePlaceholders` would do anyway.
 */

import type { MigrationInterface, QueryRunner } from 'typeorm';

import {
  refreshSeededTemplateCopy,
  templateDefaultRows,
} from '../modules/notification/seed/notification-template-defaults.js';

export function emailFrameTemplateKeys(): string[] {
  return templateDefaultRows()
    .filter((row) => row.channel === 'email' && row.enabled)
    .map((row) => row.key);
}

export class EmailFrameRedesign1789012880000 implements MigrationInterface {
  name = 'EmailFrameRedesign1789012880000';

  async up(queryRunner: QueryRunner): Promise<void> {
    await refreshSeededTemplateCopy(queryRunner, emailFrameTemplateKeys(), ['email']);
  }

  async down(): Promise<void> {
    // The rows stay — see the header; they render for the previous release.
  }
}
