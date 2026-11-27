/**
 * The two venue-hold notices — TASK-247c (`TRN-6`, `RST-7`; PRD §12 q1417).
 *
 * `business.tournament_hold_request` (a tournament asked the venue to keep a
 * round) and `events.tournament_venue_hold_decision` (the venue answered) are
 * written by `insertTemplateDefaults` and given their copy by
 * `fillTemplatePlaceholders`, which touches a row only while it is still the
 * seeder's own (the q1012 arrangement, as `1789014300000` did for the
 * tournament notices). A migration of its own, apart from
 * `1789015210000-VenueTournamentLanes`, because the suites that hand-list the
 * restaurant module's migrations build no notification tables.
 *
 * **Backward-compatible.** Template rows the release before neither reads nor
 * sends. `down` changes nothing: copy is never reversed.
 */

import type { MigrationInterface, QueryRunner } from 'typeorm';

import {
  fillTemplatePlaceholders,
  insertTemplateDefaults,
} from '../modules/notification/seed/notification-template-defaults.js';
import { TOURNAMENT_HOLD_COPY } from '../modules/notification/seed/tournament-hold-copy.js';

// Nothing but the class is exported: TypeORM loads every exported function of
// a migration file as a migration.

export class TournamentHoldNotificationCopy1789015220000 implements MigrationInterface {
  name = 'TournamentHoldNotificationCopy1789015220000';

  async up(queryRunner: QueryRunner): Promise<void> {
    await insertTemplateDefaults(queryRunner);
    await fillTemplatePlaceholders(queryRunner, Object.keys(TOURNAMENT_HOLD_COPY));
  }

  async down(): Promise<void> {
    // Copy is never reversed: the rows stay for the release before to ignore.
  }
}
