/**
 * `EmailProviderOrderSmtpFirst` against PostgreSQL — TASK-112 (PRD §12 q1222).
 *
 * The seeded `notification.email_provider_order` row of a database seeded
 * before the catalogue put `smtp` first (staging, prod) moves to the new
 * default, and nothing else does: an edited global row, a global row holding
 * an order nobody seeded, and a brand's own row all keep their value. The
 * revert is the mirror image.
 *
 * Every migration is applied (`applyFullSchema`), so `config` is the real
 * table and the row the first migration seeds is the catalogue's.
 */

import { DataSource } from 'typeorm';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';

import { dataSourceOptionsFrom } from '../../src/infra/database/data-source.options.js';
import { EmailProviderOrderSmtpFirst1789012000000 } from '../../src/migrations/1789012000000-EmailProviderOrderSmtpFirst.js';
import { applyFullSchema } from './support/full-schema.js';

const KEY = 'notification.email_provider_order';
const EDITOR = '0e0e0e0e-0000-4000-8000-000000000112';
const PREVIOUS_DEFAULT = ['sendgrid', 'brevo'];
const SMTP_FIRST = ['smtp', 'sendgrid', 'brevo'];

describe('EmailProviderOrderSmtpFirst', () => {
  let dataSource: DataSource;
  const migration = new EmailProviderOrderSmtpFirst1789012000000();

  async function run(direction: 'up' | 'down'): Promise<void> {
    const runner = dataSource.createQueryRunner();
    try {
      await migration[direction](runner);
    } finally {
      await runner.release();
    }
  }

  async function setRow(scope: string, value: string[], updatedBy: string | null): Promise<void> {
    await dataSource.query(
      `INSERT INTO config (key, scope, value_json, updated_by, updated_at)
       VALUES ($1, $2, $3::jsonb, $4, now())
       ON CONFLICT (key, scope) DO UPDATE
         SET value_json = EXCLUDED.value_json, updated_by = EXCLUDED.updated_by`,
      [KEY, scope, JSON.stringify(value), updatedBy],
    );
  }

  async function valueOf(scope: string): Promise<unknown> {
    const rows = (await dataSource.query(
      `SELECT value_json FROM config WHERE key = $1 AND scope = $2`,
      [KEY, scope],
    )) as { value_json: unknown }[];
    return rows[0]?.value_json;
  }

  beforeAll(async () => {
    await applyFullSchema();
    dataSource = new DataSource(
      dataSourceOptionsFrom({
        DATABASE_URL: process.env['DATABASE_URL'] ?? '',
        DATABASE_POOL_MAX: 2,
        OTEL_SERVICE_NAME: 'jeiger-api-integration',
      }),
    );
    await dataSource.initialize();
  }, 240_000);

  afterAll(async () => {
    await dataSource.destroy();
  });

  beforeEach(async () => {
    await dataSource.query(`DELETE FROM config WHERE key = $1 AND scope <> 'global'`, [KEY]);
  });

  it('seeds a fresh database with smtp first, so the migration has nothing to move', async () => {
    expect(await valueOf('global')).toEqual(SMTP_FIRST);
  });

  it('moves the seeded row of an older database to smtp first, and back on revert', async () => {
    await setRow('global', PREVIOUS_DEFAULT, null);

    await run('up');
    expect(await valueOf('global')).toEqual(SMTP_FIRST);

    await run('down');
    expect(await valueOf('global')).toEqual(PREVIOUS_DEFAULT);
  });

  it('leaves an order an administrator wrote, even when it equals the old default', async () => {
    await setRow('global', PREVIOUS_DEFAULT, EDITOR);
    await run('up');
    expect(await valueOf('global')).toEqual(PREVIOUS_DEFAULT);

    await setRow('global', SMTP_FIRST, EDITOR);
    await run('down');
    expect(await valueOf('global')).toEqual(SMTP_FIRST);
  });

  it('leaves an unedited global row that holds any other order', async () => {
    await setRow('global', ['brevo', 'sendgrid'], null);
    await run('up');
    expect(await valueOf('global')).toEqual(['brevo', 'sendgrid']);
  });

  it("never touches a brand's own order", async () => {
    await setRow('global', PREVIOUS_DEFAULT, null);
    await setRow('brand:acme', PREVIOUS_DEFAULT, null);

    await run('up');
    expect(await valueOf('global')).toEqual(SMTP_FIRST);
    expect(await valueOf('brand:acme')).toEqual(PREVIOUS_DEFAULT);

    await setRow('brand:acme', SMTP_FIRST, null);
    await run('down');
    expect(await valueOf('brand:acme')).toEqual(SMTP_FIRST);
  });
});
