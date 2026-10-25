/**
 * TASK-172 · `EVT-15` (PRD §12 q1272) — the invitation email gains the event's
 * Invitation Style banner: the title on the style's background in its computed
 * text colour.
 *
 * `refreshSeededTemplateCopy` replaces the `new.event_invitation` rows only
 * while they are still the seeder's own (`version = 0`, no `updated_by`): an
 * administrator's saved copy is never overwritten. The new copy renders for
 * the release before this one too — the banner is guarded by
 * `{{#if styleBackground}}`, which strict Handlebars allows when the variable
 * is missing — so a rollback needs nothing undone, and an unstyled event's
 * email is unchanged.
 */

import type { MigrationInterface, QueryRunner } from 'typeorm';

import { refreshSeededTemplateCopy } from '../modules/notification/seed/notification-template-defaults.js';

export const TASK172_TEMPLATE_KEYS = ['new.event_invitation'] as const;

export class InvitationEmailStyleCopy1789012520000 implements MigrationInterface {
  name = 'InvitationEmailStyleCopy1789012520000';

  async up(queryRunner: QueryRunner): Promise<void> {
    await refreshSeededTemplateCopy(queryRunner, TASK172_TEMPLATE_KEYS);
  }

  async down(): Promise<void> {
    // The copy stays — see the header; it renders for the previous release.
  }
}
