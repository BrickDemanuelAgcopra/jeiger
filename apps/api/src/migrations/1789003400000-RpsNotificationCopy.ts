/**
 * The RPS notification family's copy — P60 · TASK-060 (`RPS-1`, `RPS-4`,
 * `NOT-2`; PDD §9.2, §12; ADR-068).
 *
 * No schema change. Two things a database migrated before P60 lacks:
 *
 * 1. **Rows for the channels P60 added.** `RPS-4` says "via email/SMS/push",
 *    and P09 catalogued `new.rps_cycle_opened` as push + inbox and
 *    `new.rps_countdown` as push alone. `insertTemplateDefaults` is
 *    `ON CONFLICT DO NOTHING`, so it adds exactly the missing
 *    `(key, channel, locale)` rows — with copy, enabled — and leaves every
 *    existing row, edited or not, as it is.
 * 2. **Copy in the placeholder rows** P09 seeded empty and disabled.
 *    `fillTemplatePlaceholders` touches a row only while it is provably the
 *    seeder's own (version 0, no editor, empty, disabled).
 *
 * `down()` removes nothing, for the reason `CreateRsvpTables` gives: the copy is
 * data an administrator may since have edited, and a revert that deleted it
 * would destroy their work to undo ours.
 */

import type { MigrationInterface, QueryRunner } from 'typeorm';

import {
  fillTemplatePlaceholders,
  insertTemplateDefaults,
} from '../modules/notification/seed/notification-template-defaults.js';

export const P60_TEMPLATE_KEYS = [
  'new.rps_challenge',
  'new.rps_accepted',
  'new.rps_declined',
  'new.rps_cycle_opened',
  'new.rps_countdown',
  'new.rps_result',
] as const;

export class RpsNotificationCopy1789003400000 implements MigrationInterface {
  name = 'RpsNotificationCopy1789003400000';

  async up(queryRunner: QueryRunner): Promise<void> {
    await insertTemplateDefaults(queryRunner);
    await fillTemplatePlaceholders(queryRunner, P60_TEMPLATE_KEYS);
  }

  async down(): Promise<void> {
    // The copy stays — see the header.
  }
}
