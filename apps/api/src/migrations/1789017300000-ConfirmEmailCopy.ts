/**
 * TASK-265 · `AUTH-3`, `BIZ-2` (owner, 2026-12-05) — the three "confirm an
 * address" emails stop sharing one sentence. The sign-up mail said "Confirm
 * this address to finish setting up your JEIGER account", and the mail sent
 * later for a business listing said "Confirm this address" too, so somebody
 * adding a business read it as their sign-up again. Now: sign-up says "Confirm
 * your email to finish setting up your JEIGER account", a change of address
 * says "Confirm your new email address", and a listing says "Confirm the
 * business email for <name>".
 *
 * `refreshSeededTemplateCopy` replaces the email rows only while they are still
 * the seeder's own (`version = 0`, no `updated_by`); an administrator's saved
 * copy is never overwritten. The variables are unchanged, so the release
 * before this one renders the new copy too, and a rollback needs nothing
 * undone.
 */

import type { MigrationInterface, QueryRunner } from 'typeorm';

import { refreshSeededTemplateCopy } from '../modules/notification/seed/notification-template-defaults.js';

export const TASK265_TEMPLATE_KEYS = [
  'account.verification',
  'account.email_change',
  'business.submission_verify',
] as const;

export class ConfirmEmailCopy1789017300000 implements MigrationInterface {
  name = 'ConfirmEmailCopy1789017300000';

  async up(queryRunner: QueryRunner): Promise<void> {
    await refreshSeededTemplateCopy(queryRunner, TASK265_TEMPLATE_KEYS, ['email']);
  }

  async down(): Promise<void> {
    // The copy stays — see the header; it renders for the previous release.
  }
}
