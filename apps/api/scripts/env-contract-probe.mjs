/**
 * `pnpm --filter api env:probe` — start each server deployable with ONLY the
 * environment variables its own schema declares, and report what it demanded
 * that the schema does not have.
 *
 * ## Why this exists
 *
 * `packages/config/src/env.schema.ts` gives each deployable its own schema, and
 * the point of that is least privilege: the header says "apps/web cannot
 * accidentally acquire a Stripe secret key by extending the API's schema".
 * Nothing checked that the schemas were *sufficient*, and three things hid the
 * gap completely:
 *
 *   · `docker-compose.apps.yml` hands every API-family container `api-core`'s
 *     full environment, so a worker missing a variable never noticed;
 *   · the integration suite and `search:reindex` build the worker and indexer
 *     module graphs from the developer `.env`, which is also `api-core`'s;
 *   · a Nest module that pulls in `ConfigModule.forRoot(apiEnvSchema)` replaces
 *     the contract wholesale, so the process validates the wrong schema and
 *     passes.
 *
 * P38 · TASK-038 found three defects the first time the Helm chart gave each
 * pod exactly its declared environment: `ContentModule` importing `EnvModule`
 * (so `api-worker` and `indexer` demanded `COLYSEUS_URL`), the same module
 * calling `env.get('MEDIA_TMP_DIR')` on schemas that do not declare it, and
 * `indexerEnvSchema` missing `storageEnv` and `authEnv` outright — which the
 * `indexer` needs because `InfraModule` builds a `StorageService` and
 * `IdentityModule` builds `KeyMaterial`.
 *
 * ## It needs the local data plane
 *
 * A process that boots opens PostgreSQL, Cassandra, Redis and OpenSearch
 * connections, so this is not a unit test — `pnpm infra:up` first, and
 * `pnpm --filter api build` before that. It reads `.env` for the *values* and
 * each schema for the *keys*, which is what makes it a contract check rather
 * than a smoke test: the values are a developer's, the key set is the
 * deployment's.
 *
 * ## Reading the output
 *
 * `booted` means the process reached a listening or idling state with nothing
 * but its own variables. Anything else prints the key it asked for, and the
 * answer is one of two things and it matters which:
 *
 *   · the schema is wrong — the process genuinely needs that variable, and the
 *     group belongs in it (as `storageEnv` did for the indexer);
 *   · the module graph is wrong — something is constructed that has no consumer
 *     in this process, and the fix is there rather than in the schema.
 *
 * Adding a variable to a schema is the easy answer and it is not always the
 * right one: every key added is a credential some deployable now holds.
 */

import { spawn } from 'node:child_process';
import { existsSync, readFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

import { ENV_SCHEMAS } from '@jeiger/config';

const apiDir = resolve(dirname(fileURLToPath(import.meta.url)), '..');

/** The four server deployables and the built entry point each one runs. */
const DEPLOYABLES = [
  ['api-core', 'dist/main.js'],
  ['api-worker', 'dist/worker.js'],
  ['notification-worker', 'dist/notification.js'],
  ['indexer', 'dist/indexer.js'],
];

/**
 * How long to let a process run before calling it booted.
 *
 * These are long-lived processes: success is "it did not exit", so the only
 * signal is the absence of a failure within a window. Ten seconds is well past
 * the point where a missing variable throws — `ConfigModule.forRoot` validates
 * before anything connects — and short enough to run all four in under a
 * minute.
 */
const BOOT_WINDOW_MS = 10_000;

const envFile = resolve(apiDir, '.env');
if (!existsSync(envFile)) {
  console.error('env:probe needs apps/api/.env for the VALUES. Copy .env.example and fill it in.');
  process.exit(2);
}

/** `.env` parsed into a map, ignoring comments and blank lines. */
const values = new Map(
  readFileSync(envFile, 'utf8')
    .split('\n')
    .map((line) => /^([A-Z][A-Z0-9_]*)=(.*)$/u.exec(line.trim()))
    .filter((match) => match !== null)
    .map((match) => [match[1], match[2]]),
);

/**
 * Only the keys the schema declares, plus the handful the *operating system*
 * needs to run a Node process at all. PATH and the Windows system directories
 * are not application configuration and their absence would fail for a reason
 * that has nothing to do with the contract.
 */
function environmentFor(deployable) {
  const declared = Object.keys(ENV_SCHEMAS[deployable].shape);
  const env = { NODE_ENV: 'production', PATH: process.env.PATH };
  for (const passthrough of ['SystemRoot', 'windir', 'TEMP', 'TMP', 'HOME', 'USERPROFILE']) {
    if (process.env[passthrough]) env[passthrough] = process.env[passthrough];
  }
  for (const key of declared) {
    if (values.has(key)) env[key] = values.get(key);
  }
  return { env, declared };
}

/** @returns `{ ok, detail }` for one deployable. */
async function probe(deployable, entry) {
  const { env, declared } = environmentFor(deployable);
  const child = spawn(process.execPath, [entry], {
    cwd: apiDir,
    env,
    stdio: ['ignore', 'pipe', 'pipe'],
  });

  let output = '';
  child.stdout.on('data', (chunk) => (output += chunk));
  child.stderr.on('data', (chunk) => (output += chunk));

  const exited = await new Promise((settle) => {
    const timer = setTimeout(() => settle(null), BOOT_WINDOW_MS);
    child.once('exit', (code) => {
      clearTimeout(timer);
      settle(code ?? 0);
    });
  });

  // SIGTERM rather than SIGKILL, so the shutdown hooks close the connections
  // this probe just opened. A probe that left a pool behind would make the next
  // one fail for its own reasons.
  if (exited === null) child.kill('SIGTERM');

  if (exited === null)
    return { ok: true, detail: `booted on ${declared.length} declared variables` };

  // `EnvService.get` is `getOrThrow`, so a variable absent from the schema
  // fails with the key in the message. `createEnvValidator` reports every
  // missing and invalid key at once instead.
  const undeclared = [
    ...new Set(
      [...output.matchAll(/Configuration key "([A-Z0-9_]+)" does not exist/gu)].map(([, k]) => k),
    ),
  ];
  const missing = [...output.matchAll(/missing: \[?\s*([A-Z0-9_,\s'"]+)/gu)].map(([, list]) =>
    list.replaceAll(/['"\s]/gu, ''),
  );

  if (undeclared.length > 0) {
    return {
      ok: false,
      detail: `read a key its schema does not declare: ${undeclared.join(', ')}`,
    };
  }
  if (missing.length > 0) {
    return {
      ok: false,
      detail: `validation refused the environment; missing ${missing.join(' ')}`,
    };
  }
  const firstError = output
    .split('\n')
    .find((line) => /ERROR|Error:/u.test(line))
    ?.trim();
  return { ok: false, detail: `exited ${exited}${firstError ? `: ${firstError}` : ''}` };
}

let failed = 0;
for (const [deployable, entry] of DEPLOYABLES) {
  if (!existsSync(resolve(apiDir, entry))) {
    console.error(`env:probe: ${entry} is missing. Run \`pnpm --filter api build\` first.`);
    process.exit(2);
  }
  const { ok, detail } = await probe(deployable, entry);
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${deployable.padEnd(20)} ${detail}`);
  if (!ok) failed += 1;
}

if (failed > 0) {
  console.error(
    `\n${failed} deployable(s) cannot start on their own contract. Either the schema is ` +
      'incomplete, or the module graph constructs something that process has no use for. ' +
      'See the header of this file — the second is the answer more often than it looks.',
  );
  process.exitCode = 1;
}
