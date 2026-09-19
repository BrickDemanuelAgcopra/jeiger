/**
 * Copy for P76's three gift notices (`HOME-5`, `COL-2`; PDD §12):
 * `new.gift_received` (which gains an `sms` row — a gift addressed to a phone
 * number is told by text), `new.gift_redeemed` and `new.wishlist_item_gifted`.
 *
 * The P68/P69/P70 arrangement: `insertTemplateDefaults` first, so a database
 * seeded before the `sms` channel existed gets its row (off and empty); then
 * `fillTemplatePlaceholders`, which fills **untouched** rows only, so an
 * administrator's edit survives. Its own migration so a commerce-only
 * integration suite can apply the gift tables without the notification tables.
 * Not reversed in `down`: the copy stays.
 */

import type { MigrationInterface, QueryRunner } from 'typeorm';

import {
  fillTemplatePlaceholders,
  insertTemplateDefaults,
} from '../modules/notification/seed/notification-template-defaults.js';

export const P76_TEMPLATE_KEYS = [
  'new.gift_received',
  'new.gift_redeemed',
  'new.wishlist_item_gifted',
] as const;

export class GiftNotificationCopy1789005710000 implements MigrationInterface {
  name = 'GiftNotificationCopy1789005710000';

  async up(queryRunner: QueryRunner): Promise<void> {
    await insertTemplateDefaults(queryRunner);
    await fillTemplatePlaceholders(queryRunner, P76_TEMPLATE_KEYS);
  }

  async down(): Promise<void> {
    // The copy stays — see the header.
  }
}
