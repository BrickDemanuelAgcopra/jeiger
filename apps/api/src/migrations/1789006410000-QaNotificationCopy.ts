/**
 * Copy for P83a's new-answer notice (`QA-1`, feature map §20 row 1).
 *
 * The P76 arrangement: `insertTemplateDefaults` first, so a database seeded
 * before the key had copy gets its row; then `fillTemplatePlaceholders`, which
 * fills **untouched** rows only (`version = 0 AND updated_by IS NULL`) — so a
 * row an administrator already wrote keeps what they wrote. Its own file, so a
 * content-only integration suite can apply the Q&A tables without the
 * notification tables. Not reversed in `down`: the copy stays.
 *
 * `reviews_content.qa_answer` has been catalogued as a placeholder since P09;
 * P83a is the prompt that fires it, so P83a writes its words.
 */

import type { MigrationInterface, QueryRunner } from 'typeorm';

import {
  fillTemplatePlaceholders,
  insertTemplateDefaults,
} from '../modules/notification/seed/notification-template-defaults.js';

export const P83_TEMPLATE_KEYS = ['reviews_content.qa_answer'] as const;

export class QaNotificationCopy1789006410000 implements MigrationInterface {
  name = 'QaNotificationCopy1789006410000';

  async up(queryRunner: QueryRunner): Promise<void> {
    await insertTemplateDefaults(queryRunner);
    await fillTemplatePlaceholders(queryRunner, P83_TEMPLATE_KEYS);
  }

  async down(): Promise<void> {
    // The copy stays — see the header.
  }
}
