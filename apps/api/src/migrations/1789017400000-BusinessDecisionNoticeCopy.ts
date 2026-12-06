/**
 * TASK-267 · `BIZ-2`, PRD §12 q1487 — copy for `business.approval`, the notice
 * of a decision on a business submission (approved, not approved, or more
 * information needed).
 *
 * `SubmissionService.announceDecision` has fired it since P19 into the empty,
 * disabled placeholder P09 seeded, so every decision was a `notification_log`
 * refusal and no merchant was ever told. `insertTemplateDefaults` first, so a
 * database seeded before the key existed gets its rows; then
 * `fillTemplatePlaceholders`, which fills **untouched** rows only, so an
 * administrator's own copy survives. Not reversed in `down`: the copy stays.
 * The release before sends `kind`/`status`/`note` only, and the renderer
 * compiles with `strict: true`, so after a rollback the missing flags fail the
 * render and the notice is refused and logged — no email, as before, never a
 * blank one.
 */

import type { MigrationInterface, QueryRunner } from 'typeorm';

import {
  fillTemplatePlaceholders,
  insertTemplateDefaults,
} from '../modules/notification/seed/notification-template-defaults.js';

export const TASK267_TEMPLATE_KEYS = ['business.approval'] as const;

export class BusinessDecisionNoticeCopy1789017400000 implements MigrationInterface {
  name = 'BusinessDecisionNoticeCopy1789017400000';

  async up(queryRunner: QueryRunner): Promise<void> {
    await insertTemplateDefaults(queryRunner);
    await fillTemplatePlaceholders(queryRunner, TASK267_TEMPLATE_KEYS);
  }

  async down(): Promise<void> {
    // The copy stays — see the header.
  }
}
