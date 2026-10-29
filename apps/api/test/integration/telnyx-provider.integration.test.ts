/**
 * `TelnyxProvider` against PostgreSQL — TASK-111 (ADR-175, PRD §12 q1221).
 *
 * The provider-key CHECKs take `sms.telnyx` and still take the retired
 * `sms.twilio`, so the release before this one survives a rollback; the two
 * seeded receptionist rows of an older database move to the Telnyx defaults
 * and back, and nothing an administrator wrote moves at all.
 *
 * Every migration is applied (`applyFullSchema`), so `config` is the real
 * table and the rows the first migration seeds are the catalogue's.
 */

import { DataSource } from 'typeorm';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { configKey } from '@jeiger/contracts';

import { dataSourceOptionsFrom } from '../../src/infra/database/data-source.options.js';
import { TelnyxProvider1789012710000 } from '../../src/migrations/1789012710000-TelnyxProvider.js';
import { applyFullSchema } from './support/full-schema.js';

const PROVIDERS = 'receptionist.telephony_providers';
const VOICES = 'receptionist.voices';
const EDITOR = '0e0e0e0e-0000-4000-8000-000000000111';

const OLD_VOICES = [
  {
    key: 'warm',
    label: 'Warm',
    voices: {
      'en-US': { twilio: 'Polly.Joanna-Neural' },
      'es-US': { twilio: 'Polly.Lupe-Neural' },
    },
  },
  {
    key: 'calm',
    label: 'Calm',
    voices: {
      'en-US': { twilio: 'Polly.Matthew-Neural' },
      'es-US': { twilio: 'Polly.Pedro-Neural' },
    },
  },
];

function defaultOf(key: string): unknown {
  const definition = configKey(key);
  if (definition === undefined) throw new Error(`${key} is not catalogued`);
  return definition.default;
}

describe('TelnyxProvider', () => {
  let dataSource: DataSource;
  const migration = new TelnyxProvider1789012710000();

  /** In a transaction, as `migrationsTransactionMode: 'each'` runs it: a failed revert leaves nothing behind. */
  async function run(direction: 'up' | 'down'): Promise<void> {
    const runner = dataSource.createQueryRunner();
    await runner.startTransaction();
    try {
      await migration[direction](runner);
      await runner.commitTransaction();
    } catch (error) {
      await runner.rollbackTransaction();
      throw error;
    } finally {
      await runner.release();
    }
  }

  async function setRow(key: string, value: unknown, updatedBy: string | null): Promise<void> {
    await dataSource.query(
      `INSERT INTO config (key, scope, value_json, updated_by, updated_at)
       VALUES ($1, 'global', $2::jsonb, $3, now())
       ON CONFLICT (key, scope) DO UPDATE
         SET value_json = EXCLUDED.value_json, updated_by = EXCLUDED.updated_by`,
      [key, JSON.stringify(value), updatedBy],
    );
  }

  async function valueOf(key: string): Promise<unknown> {
    const rows = (await dataSource.query(
      `SELECT value_json FROM config WHERE key = $1 AND scope = 'global'`,
      [key],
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
    for (const table of ['integration_providers', 'integration_errors']) {
      // oxlint-disable-next-line no-await-in-loop -- two tables, one connection.
      await dataSource.query(
        `DELETE FROM ${table} WHERE provider_key IN ('sms.telnyx', 'sms.twilio')`,
      );
    }
    await setRow(PROVIDERS, defaultOf(PROVIDERS), null);
    await setRow(VOICES, defaultOf(VOICES), null);
  });

  it('ships the Telnyx defaults', () => {
    expect(defaultOf(PROVIDERS)).toEqual(['telnyx']);
    expect(JSON.stringify(defaultOf(VOICES))).not.toContain('twilio');
  });

  it('takes a Telnyx row and still takes a Twilio one, so the release before survives a rollback', async () => {
    for (const key of ['sms.telnyx', 'sms.twilio']) {
      // oxlint-disable-next-line no-await-in-loop -- each key in turn, one connection.
      await dataSource.query(`INSERT INTO integration_providers (provider_key) VALUES ($1)`, [key]);
      // oxlint-disable-next-line no-await-in-loop -- as above.
      await dataSource.query(
        `INSERT INTO integration_errors (provider_key, operation, code) VALUES ($1, 'send', 'probe')`,
        [key],
      );
    }
    await expect(
      dataSource.query(`INSERT INTO integration_providers (provider_key) VALUES ('sms.nobody')`),
    ).rejects.toMatchObject({ constraint: 'integration_providers_provider_key_check' });
  });

  it('moves the seeded receptionist rows of an older database, and back on revert', async () => {
    await setRow(PROVIDERS, ['twilio'], null);
    await setRow(VOICES, OLD_VOICES, null);

    await run('up');
    expect(await valueOf(PROVIDERS)).toEqual(['telnyx']);
    expect(await valueOf(VOICES)).toEqual(defaultOf(VOICES));

    await run('down');
    expect(await valueOf(PROVIDERS)).toEqual(['twilio']);
    expect(await valueOf(VOICES)).toEqual(OLD_VOICES);
    await run('up');
  });

  it('leaves rows an administrator wrote, even when they equal the old defaults', async () => {
    await setRow(PROVIDERS, ['twilio'], EDITOR);
    await setRow(VOICES, OLD_VOICES, EDITOR);
    await run('up');
    expect(await valueOf(PROVIDERS)).toEqual(['twilio']);
    expect(await valueOf(VOICES)).toEqual(OLD_VOICES);
  });

  it('refuses to revert while a row names Telnyx, rather than deleting it', async () => {
    await dataSource.query(
      `INSERT INTO integration_providers (provider_key) VALUES ('sms.telnyx')`,
    );
    await expect(run('down')).rejects.toMatchObject({
      constraint: 'integration_providers_provider_key_check',
    });
  });
});
