/**
 * TASK-211 · `RPS-5` (PRD §12 q1335 D1, q1338) — the result and fallback
 * notices stop saying the event is confirmed: a result asks the loser, and the
 * fallback's 50/50 needs both people's yes.
 *
 * `refreshSeededTemplateCopy` replaces `new.rps_result` and `new.rps_fallback`
 * only while they are still the seeder's own (`version = 0`, no `updated_by`);
 * an administrator's saved copy is never overwritten. The variables are the
 * same as before, so the release before this one renders the new copy too, and
 * a rollback needs nothing undone. `rps_challenge` is off in production, so no
 * production notice is sent under either wording until TASK-211 is live (D2).
 */

import type { MigrationInterface, QueryRunner } from 'typeorm';

import { refreshSeededTemplateCopy } from '../modules/notification/seed/notification-template-defaults.js';

export const TASK211_TEMPLATE_KEYS = ['new.rps_result', 'new.rps_fallback'] as const;

export class RpsConfirmationCopy1789012590000 implements MigrationInterface {
  name = 'RpsConfirmationCopy1789012590000';

  async up(queryRunner: QueryRunner): Promise<void> {
    await refreshSeededTemplateCopy(queryRunner, TASK211_TEMPLATE_KEYS);
  }

  async down(): Promise<void> {
    // The copy stays — see the header; it renders for the previous release.
  }
}
