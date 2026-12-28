/**
 * TASK-309, step 2 (`BIZ-14`, PRD §12 q541): the lead, quote, appointment,
 * venue and theme alerts get a link that opens their own item.
 *
 * Their seeded copy names ids (`/b/{{businessId}}/…`) the senders have passed
 * since v0.7.128. The renderer is strict, so this waited for that release: a
 * rollback now returns to one that passes them. `refreshSeededTemplateCopy`
 * leaves a row an administrator has saved alone.
 *
 * Not reversed in `down`: the copy stays.
 */

import type { MigrationInterface, QueryRunner } from 'typeorm';

import { refreshSeededTemplateCopy } from '../modules/notification/seed/notification-template-defaults.js';

const RELINKED = [
  'business.lead',
  'business.quote_reply',
  'business.quote_received',
  'business.lead_update',
  'business.appointment_requested',
  'business.appointment_update',
  'business.venue_request',
  'business.theme_product_used',
];

export class BusinessAlertLinks1789018700000 implements MigrationInterface {
  name = 'BusinessAlertLinks1789018700000';

  async up(queryRunner: QueryRunner): Promise<void> {
    await refreshSeededTemplateCopy(queryRunner, RELINKED);
  }

  async down(): Promise<void> {
    // The copy stays — see the header.
  }
}
