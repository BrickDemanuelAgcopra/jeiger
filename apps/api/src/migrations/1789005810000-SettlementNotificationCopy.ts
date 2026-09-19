/**
 * Copy for P77's three settlement notices (`CS-8`, `PAY-3`; PDD §13):
 * `account.settlement_payment_due`, `account.settlement_charged` and
 * `account.settlement_refunded`.
 *
 * The P76 arrangement: `insertTemplateDefaults` first, so a database seeded
 * before these keys existed gets their rows; then `fillTemplatePlaceholders`,
 * which fills **untouched** rows only. Its own migration so a commerce-only
 * integration suite can apply the settlement tables without the notification
 * tables. Not reversed in `down`: the copy stays.
 */

import type { MigrationInterface, QueryRunner } from 'typeorm';

import {
  fillTemplatePlaceholders,
  insertTemplateDefaults,
} from '../modules/notification/seed/notification-template-defaults.js';

export const P77_TEMPLATE_KEYS = [
  'account.settlement_payment_due',
  'account.settlement_charged',
  'account.settlement_refunded',
] as const;

export class SettlementNotificationCopy1789005810000 implements MigrationInterface {
  name = 'SettlementNotificationCopy1789005810000';

  async up(queryRunner: QueryRunner): Promise<void> {
    await insertTemplateDefaults(queryRunner);
    await fillTemplatePlaceholders(queryRunner, P77_TEMPLATE_KEYS);
  }

  async down(): Promise<void> {
    // The copy stays — see the header.
  }
}
