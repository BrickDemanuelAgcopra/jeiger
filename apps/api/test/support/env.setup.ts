/**
 * Load `apps/api/.env.example` into `process.env` before any test boots the app.
 *
 * This is deliberately the *example* file and not a fixture: `apiEnvSchema`
 * validates it on every run, so a variable added to the schema but not to
 * `.env.example` — the file a new developer copies — fails the suite. The two
 * drifting apart is otherwise only discovered by whoever onboards next.
 *
 * `NODE_ENV` is forced to `test` afterwards, overriding the file's
 * `development`, so nothing here can enable a development-only affordance.
 *
 * The four identity key paths are then overridden with a freshly generated set
 * (`keys.setup.ts`). The example file points at `.keys/*`, which a developer
 * generates with `pnpm --filter api keys:dev` and which is git-ignored — so a
 * clean checkout has no key material, and P10 made key material a boot-time
 * dependency of every suite that starts the app.
 */

import { Logger } from '@nestjs/common';
import { existsSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

import { useTestKeys } from './keys.setup.js';

const packageRoot = resolve(dirname(fileURLToPath(import.meta.url)), '../..');
const exampleEnvPath = resolve(packageRoot, '.env.example');

if (!existsSync(exampleEnvPath)) {
  throw new Error(
    `Expected ${exampleEnvPath} to exist; the API env contract is validated against it.`,
  );
}

process.loadEnvFile(exampleEnvPath);
process.env['NODE_ENV'] = 'test';
// The example points at `infra/local/certs/ca.crt`, which `pnpm infra:up`
// generates and git ignores. On a clean checkout — a CI runner — the file does
// not exist, and `readCaCertificate` rightly refuses to boot without a CA it
// was told to use (TASK-108f: the composition-root boots failed only there).
// No unit test reaches PostgreSQL, so the path is dropped rather than faked.
const caPath = process.env['DATABASE_SSL_CA_PATH'];
if (caPath !== undefined && !existsSync(resolve(packageRoot, caPath))) {
  delete process.env['DATABASE_SSL_CA_PATH'];
}
useTestKeys();
// The suite boots a real HTTP server per file; at `debug` every request would
// print a full req/res object and bury the assertions. `fatal` keeps the
// logger wired — so its configuration is still exercised — while emitting
// nothing for a passing run.
process.env['LOG_LEVEL'] = 'fatal';

// Silence Nest's default console logger for classes constructed outside an
// application — the infra services log connection state and dead letters, and a
// passing run would otherwise bury its own assertions. `createApp` immediately
// calls `app.useLogger(pino)`, which replaces this, so the e2e suites still
// exercise the real logging configuration.
Logger.overrideLogger(false);
