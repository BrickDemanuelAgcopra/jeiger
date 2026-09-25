/**
 * Copy for P88a's organizer broadcast (`NOT-1`; ADR-112).
 *
 * The P76 arrangement: `insertTemplateDefaults` first, so a database seeded
 * before the key existed gets its row; then `fillTemplatePlaceholders`, which
 * fills **untouched** rows only — `events.organizer_broadcast` has been a
 * catalogued placeholder since P09, so its rows exist on every database, empty
 * and disabled, and an administrator who already wrote copy keeps it. Its own
 * file so a suite that only needs the broadcast tables need not apply the
 * notification tables. Not reversed in `down`: the copy stays.
 */

import type { MigrationInterface, QueryRunner } from 'typeorm';

import {
  fillTemplatePlaceholders,
  insertTemplateDefaults,
} from '../modules/notification/seed/notification-template-defaults.js';

export const P88_TEMPLATE_KEYS = ['events.organizer_broadcast'] as const;

export class BroadcastNotificationCopy1789007710000 implements MigrationInterface {
  name = 'BroadcastNotificationCopy1789007710000';

  async up(queryRunner: QueryRunner): Promise<void> {
    await insertTemplateDefaults(queryRunner);
    await fillTemplatePlaceholders(queryRunner, P88_TEMPLATE_KEYS);
  }

  async down(): Promise<void> {
    // The copy stays — see the header.
  }
}
