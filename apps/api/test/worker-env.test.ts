/**
 * `WorkerEnvModule` types its `EnvService` against `ApiEnv` while validating
 * `workerEnvSchema`, and that is only sound because the worker's schema is a
 * strict *subset* of the API's.
 *
 * This asserts the subset relation, so a variable added to `workerEnvSchema`
 * alone fails here rather than at runtime in a pod, as
 * `EnvService.getOrThrow('SOMETHING')` throwing on a key the type said existed.
 */

import { readFileSync, readdirSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

import { apiEnvSchema, workerEnvSchema } from '@jeiger/config';
import { describe, expect, it } from 'vitest';

const apiKeys = new Set(Object.keys(apiEnvSchema.shape));
const workerKeys = Object.keys(workerEnvSchema.shape);

describe('workerEnvSchema', () => {
  it('declares only keys `apiEnvSchema` also declares', () => {
    expect(workerKeys.filter((key) => !apiKeys.has(key))).toEqual([]);
  });

  it('declares the messaging credentials the notification worker sends with', () => {
    for (const key of [
      'TWILIO_ACCOUNT_SID',
      'TWILIO_AUTH_TOKEN',
      'TWILIO_MESSAGING_SERVICE_SID',
      'EMAIL_PROVIDER',
      'EMAIL_FROM_ADDRESS',
      'EMAIL_FROM_NAME',
      'SMTP_URL',
      'SENDGRID_API_KEY',
      'BREVO_API_KEY',
      'NOTIFICATION_UNSUBSCRIBE_SECRET',
    ]) {
      expect(workerKeys, key).toContain(key);
    }
  });

  it('declares the three stores the worker actually opens', () => {
    for (const key of ['DATABASE_URL', 'REDIS_URL', 'CASSANDRA_CONTACT_POINTS']) {
      expect(workerKeys).toContain(key);
    }
  });

  it('declares no OpenSearch or Colyseus variable — a notification worker uses neither', () => {
    // This is why `NotificationWorkerModule` imports the store modules
    // individually rather than `InfraModule`, which would open an OpenSearch
    // client from variables that are not there.
    for (const key of ['OPENSEARCH_URL', 'OPENSEARCH_INDEX_PREFIX', 'COLYSEUS_URL']) {
      expect(workerKeys).not.toContain(key);
    }
  });
});

/**
 * Each of the four env modules calls `ConfigModule.forRoot` with its OWN
 * schema, and every one of them is `@Global()`. Two consequences follow, and
 * the second is the one this sweep exists for.
 *
 * A module anywhere in the graph that writes `imports: [EnvModule]` pulls
 * `api-core`'s `ConfigModule.forRoot(apiEnvSchema)` into whatever process
 * imported it — so `api-worker` and `indexer` are validated against a contract
 * they never agreed to, and refuse to boot demanding variables their own
 * schemas deliberately omit. It needs no import at all: `inject: [EnvService]`
 * resolves through the global module, which is what `DatabaseModule`,
 * `QueueModule` and `LoggingModule` already do.
 *
 * P38 found exactly this in `ContentModule`'s `MulterModule.registerAsync`,
 * and found it only because `infra/helm/jeiger` is the first thing to give each
 * deployable precisely the environment its schema declares:
 * `docker-compose.apps.yml` hands every API-family container the full
 * `api-core` environment, which masks the difference completely.
 */
/** Every `.ts` file under a directory, as [path relative to it, contents]. */
function sources(dir: string, prefix = ''): [string, string][] {
  return readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
    const child = resolve(dir, entry.name);
    const rel = prefix ? `${prefix}/${entry.name}` : entry.name;
    if (entry.isDirectory()) return sources(child, rel);
    return entry.name.endsWith('.ts')
      ? ([[rel, readFileSync(child, 'utf8')]] as [string, string][])
      : [];
  });
}

describe('env module imports', () => {
  const srcDir = resolve(dirname(fileURLToPath(import.meta.url)), '../src');

  it.each([
    ['env/env.module.js', 'EnvModule', ['app.module.ts']],
    ['env/api-worker-env.module.js', 'ApiWorkerEnvModule', ['api-worker.module.ts']],
    ['env/worker-env.module.js', 'WorkerEnvModule', ['notification-worker.module.ts']],
    [
      'env/indexer-env.module.js',
      'IndexerEnvModule',
      // TASK-108j: `db:migrate:search`'s own root, which runs with the indexer's
      // environment but without the indexer's queue work.
      ['indexer.module.ts', 'modules/search/scripts/ensure-indexes.module.ts'],
    ],
  ])('imports %s only from its composition root', (specifier, _name, allowed) => {
    const importers = sources(srcDir)
      .filter(([path]) => !path.startsWith('env/'))
      .filter(([, text]) => text.includes(specifier))
      .map(([path]) => path)
      .toSorted();

    expect(
      importers,
      'an env module is @Global(); inject EnvService instead of importing one',
    ).toEqual(allowed);
  });
});
