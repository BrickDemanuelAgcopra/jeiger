/**
 * The lane waitlist's offer notice — TASK-243n (`RST-6`; PRD §12 q1462).
 *
 * `events.venue_waitlist_offer` (lanes came free and are held for the
 * organizer at the head of the line) is written by `insertTemplateDefaults` and
 * given its copy by `fillTemplatePlaceholders`, which touches a row only while
 * it is still the seeder's own (the q1012 arrangement). A migration of its own,
 * apart from `1789016200000-VenueWaitlist`, because the suites that hand-list
 * the restaurant module's migrations build no notification tables.
 *
 * **Backward-compatible.** A template row the release before neither reads nor
 * sends. `down` changes nothing: copy is never reversed.
 */

import type { MigrationInterface, QueryRunner } from 'typeorm';

import {
  fillTemplatePlaceholders,
  insertTemplateDefaults,
} from '../modules/notification/seed/notification-template-defaults.js';
import { VENUE_WAITLIST_COPY } from '../modules/notification/seed/venue-waitlist-copy.js';

// Nothing but the class is exported: TypeORM loads every exported function of
// a migration file as a migration.

export class VenueWaitlistNotificationCopy1789016210000 implements MigrationInterface {
  name = 'VenueWaitlistNotificationCopy1789016210000';

  async up(queryRunner: QueryRunner): Promise<void> {
    await insertTemplateDefaults(queryRunner);
    await fillTemplatePlaceholders(queryRunner, Object.keys(VENUE_WAITLIST_COPY));
  }

  async down(): Promise<void> {
    // Copy is never reversed: the rows stay for the release before to ignore.
  }
}
