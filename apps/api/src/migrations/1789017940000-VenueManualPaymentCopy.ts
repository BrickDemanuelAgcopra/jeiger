/**
 * TASK-282 (`EVT-26`; PRD §12 q1494): the two notices of the manual QR rail —
 * `business.venue_payment_proof` and `events.venue_payment_decision` — written
 * by `insertTemplateDefaults` and given their copy by `fillTemplatePlaceholders`
 * (the q1012 arrangement). A migration of its own, because the suites that
 * hand-list the restaurant module's migrations build no notification tables.
 *
 * **Backward-compatible.** Template rows the release before neither reads nor
 * sends. `down` changes nothing: copy is never reversed.
 */

import type { MigrationInterface, QueryRunner } from 'typeorm';

import {
  fillTemplatePlaceholders,
  insertTemplateDefaults,
} from '../modules/notification/seed/notification-template-defaults.js';
import { VENUE_MANUAL_PAYMENT_COPY } from '../modules/notification/seed/venue-manual-payment-copy.js';

// Nothing but the class is exported: TypeORM loads every exported function of
// a migration file as a migration.

export class VenueManualPaymentCopy1789017940000 implements MigrationInterface {
  name = 'VenueManualPaymentCopy1789017940000';

  async up(queryRunner: QueryRunner): Promise<void> {
    await insertTemplateDefaults(queryRunner);
    await fillTemplatePlaceholders(queryRunner, Object.keys(VENUE_MANUAL_PAYMENT_COPY));
  }

  async down(): Promise<void> {
    // Copy is never reversed: the rows stay for the release before to ignore.
  }
}
