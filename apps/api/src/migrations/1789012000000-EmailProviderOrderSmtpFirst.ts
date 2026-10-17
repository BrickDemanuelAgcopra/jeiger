/**
 * `smtp` first in `notification.email_provider_order` — TASK-112 (`NOT-1`,
 * PRD §12 q1222: Amazon SES over the existing SMTP adapter).
 *
 * The catalogue default became `['smtp', 'sendgrid', 'brevo']`, but
 * `insertConfigDefaults` writes with `ON CONFLICT DO NOTHING`, so a database
 * seeded before it (staging, prod) keeps `['sendgrid', 'brevo']`. That row
 * still sends through SES today — neither vendor has a key, so the registry
 * falls back to `EMAIL_PROVIDER=smtp` — but a key sealed for either later would
 * silently become the primary. This moves the seeded row, and only that row:
 *
 * - the `global` scope, never a brand's own order;
 * - `updated_by IS NULL` — nobody has edited it (the P90 `CmsMediaOwner` rule);
 * - exactly the old default, so an order somebody chose is left alone.
 *
 * Backward-compatible with the release before it: the key's schema has
 * accepted `smtp` since P09, so a rolled-back image parses the new row.
 */

import type { MigrationInterface, QueryRunner } from 'typeorm';

const PREVIOUS_DEFAULT = JSON.stringify(['sendgrid', 'brevo']);
const SMTP_FIRST = JSON.stringify(['smtp', 'sendgrid', 'brevo']);

export class EmailProviderOrderSmtpFirst1789012000000 implements MigrationInterface {
  name = 'EmailProviderOrderSmtpFirst1789012000000';

  async up(queryRunner: QueryRunner): Promise<void> {
    await move(queryRunner, PREVIOUS_DEFAULT, SMTP_FIRST);
  }

  async down(queryRunner: QueryRunner): Promise<void> {
    await move(queryRunner, SMTP_FIRST, PREVIOUS_DEFAULT);
  }
}

async function move(queryRunner: QueryRunner, from: string, to: string): Promise<void> {
  await queryRunner.query(
    `UPDATE config
        SET value_json = $2::jsonb, updated_at = now()
      WHERE key = 'notification.email_provider_order'
        AND scope = 'global'
        AND updated_by IS NULL
        AND value_json = $1::jsonb`,
    [from, to],
  );
}
