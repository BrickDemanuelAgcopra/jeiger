/**
 * TASK-108o · `db:seed:staging` boots `AppModule` in script mode and joins no
 * event-stream consumer group (PRD §12 q1215).
 *
 * The script itself is imported, so its top-level code runs here as the Helm
 * seed hook runs it: the guard, `AppModule`, every contributor, `close()`.
 * `AppModule` carries `api-core`'s `@OnDomainEvent` consumers; without script
 * mode each one creates its group on the stream and reads from it for as long
 * as the seed runs (mutation check: drop the script's `enter-script-mode.js`
 * import and groups appear).
 *
 * The secret is made up for this test; it only has to be long enough.
 */
import { Redis } from 'ioredis';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';

import { consumerGroups, destroyConsumerGroups } from './support/consumer-groups.js';
import { applyFullSchema } from './support/full-schema.js';

const SEED_ENV = {
  JEIGER_ENV: 'staging',
  STAGING_SEED_ALLOW: 'true',
  STAGING_SEED_SECRET: 'task-108o-made-up-seed-secret',
} as const;

describe('db:seed:staging and the event bus (TASK-108o)', () => {
  let connection: Redis;
  const saved = new Map<string, string | undefined>();

  beforeAll(async () => {
    await applyFullSchema();
    connection = new Redis(process.env['REDIS_URL'] ?? '', { maxRetriesPerRequest: null });
    for (const [key, value] of Object.entries(SEED_ENV)) {
      saved.set(key, process.env[key]);
      process.env[key] = value;
    }
  }, 120_000);

  afterAll(() => {
    for (const [key, value] of saved) {
      if (value === undefined) Reflect.deleteProperty(process.env, key);
      else process.env[key] = value;
    }
    connection.disconnect();
  });

  it('seeds, and joins no consumer group', async () => {
    await destroyConsumerGroups(connection);
    expect(await consumerGroups(connection)).toEqual([]);

    const argv = process.argv;
    process.argv = [argv[0] ?? 'node', 'seed-staging.js'];
    const exitCodeBefore = process.exitCode;
    const log = vi.spyOn(console, 'log');
    let lines: string[] = [];
    try {
      await import('../../src/infra/staging-seed/scripts/seed-staging.js');
    } finally {
      process.argv = argv;
      lines = log.mock.calls.map((call) => String(call[0]));
      log.mockRestore();
    }
    const exitCode = process.exitCode;
    process.exitCode = exitCodeBefore;

    expect(exitCode, 'db:seed:staging reported a failure').not.toBe(1);
    // The seed ran to the end, rather than the groups being empty because
    // nothing booted.
    expect(lines).toContain('db:seed:staging: done.');
    expect(await consumerGroups(connection)).toEqual([]);
  }, 300_000);
});
