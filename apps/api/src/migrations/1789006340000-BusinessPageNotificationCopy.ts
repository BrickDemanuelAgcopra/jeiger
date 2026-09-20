/**
 * Copy for P82's post notice (`PAGE-1`).
 *
 * The P76 arrangement: `insertTemplateDefaults` first, so a database seeded
 * before the key existed gets its row; then `fillTemplatePlaceholders`, which
 * fills **untouched** rows only — so a row an administrator already wrote keeps
 * what they wrote. Its own file so a business-only integration suite can apply
 * the page tables without the notification tables. Not reversed in `down`: the
 * copy stays.
 *
 * **The template catalogues `email` and the engine will not use it yet.** PRD
 * §12 q247: the notification engine sends email and SMS only to addresses the
 * *trigger* supplies, and no port resolves an account's own address for another
 * module — so a `{ userId }` recipient gets push and inbox, and the dispatcher
 * writes a `no_address` refusal for the email. Catalogued anyway, because §25
 * asks for an "email promotion" and the day q247 is answered this needs no
 * deploy; and every refusal is a `notification_log` row, so "why did this
 * follower not get an email?" is answerable.
 */

import type { MigrationInterface, QueryRunner } from 'typeorm';

import {
  fillTemplatePlaceholders,
  insertTemplateDefaults,
} from '../modules/notification/seed/notification-template-defaults.js';

export const P82_TEMPLATE_KEYS = ['business.post_published'] as const;

export class BusinessPageNotificationCopy1789006340000 implements MigrationInterface {
  name = 'BusinessPageNotificationCopy1789006340000';

  async up(queryRunner: QueryRunner): Promise<void> {
    await insertTemplateDefaults(queryRunner);
    await fillTemplatePlaceholders(queryRunner, P82_TEMPLATE_KEYS);
  }

  async down(): Promise<void> {
    // The copy stays — see the header.
  }
}
