/**
 * P106e · TASK-106e (`MON-3`; ADR-166 §4) — the newsletter's email copy gains
 * its two sponsored slots (`ads.top`, `ads.bottom`).
 *
 * `refreshSeededTemplateCopy` replaces the `marketing.campaign` rows only while
 * they are still the seeder's own (`version = 0`, no `updated_by`): an
 * administrator's saved copy is never overwritten, and adds the blocks by hand
 * if they want them. The new copy renders for the release before this one
 * too — it guards with `{{#if ads}}`, which strict Handlebars allows when the
 * variable is missing — so a rollback needs nothing undone.
 */

import type { MigrationInterface, QueryRunner } from 'typeorm';

import { refreshSeededTemplateCopy } from '../modules/notification/seed/notification-template-defaults.js';

export const P106E_TEMPLATE_KEYS = ['marketing.campaign'] as const;

export class MarketingEmailAdCopy1789011110000 implements MigrationInterface {
  name = 'MarketingEmailAdCopy1789011110000';

  async up(queryRunner: QueryRunner): Promise<void> {
    await refreshSeededTemplateCopy(queryRunner, P106E_TEMPLATE_KEYS);
  }

  async down(): Promise<void> {
    // The copy stays — see the header; it renders for the previous release.
  }
}
