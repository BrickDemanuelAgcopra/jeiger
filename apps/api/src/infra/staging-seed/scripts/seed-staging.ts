/**
 * `pnpm --filter api db:seed:staging` — fill a staging environment in.
 *
 * P41 · TASK-041a · PDD §19 step 1 · PRD §10 Phase 1.
 *
 *   STAGING_SEED_ALLOW=true STAGING_SEED_SECRET=… pnpm --filter api db:seed:staging
 *
 * Runs **after** `db:migrate` (it needs the tables) and **after** `db:seed` (it
 * needs the catalogued config keys, the RBAC matrix, the plans and the eleven
 * attribute families). The chart's post-install hook runs both in that order.
 *
 * ## What it is not
 *
 * Not `db:seed`. That one seeds *reference data* — catalogues that every
 * environment including production needs — and is safe everywhere. This one
 * creates thirty-four accounts with derivable passwords, grants one of them every
 * internal permission there is, and writes a business fixture. It refuses to run
 * anywhere that might be production, twice over, and has no override for the
 * `NODE_ENV=production` half.
 *
 * ## Why it builds `AppModule`
 *
 * The same reason `db:migrate:search` builds a Nest graph: the work needs the
 * module graph, not a database client. Accounts go through `UserStore` so the
 * address is encrypted and blind-indexed by the code that owns that; passwords go
 * through `PasswordHasher` so the Argon2id parameters are the shipped ones and the
 * seeded credential actually verifies at login; grants go through `RbacService` so
 * each one writes `admin_audit`.
 *
 * `AppModule` specifically, rather than a graph assembled for the seed. The one
 * real defect in the sibling `DataRightsRegistry` is that it is "built from
 * whatever the process instantiated: a module absent from `api-worker.module.ts`
 * is a module whose rows survive an erasure, silently". Using the graph that
 * already serves traffic makes that failure impossible here rather than
 * detectable.
 *
 * It boots that graph in **script mode** (`infra/script-mode`, PRD §12 q1215):
 * no BullMQ worker, no job schedule, no event-stream consumer group. Without it
 * the seed's `@OnDomainEvent` handlers joined `api-core`'s consumer groups for
 * the length of the run and took entries meant for the live pods.
 *
 * ## Output
 *
 * The per-contributor insert counts, anything deferred and why, and the account
 * table — **addresses and roles, never passwords**. A password is derived from
 * `STAGING_SEED_SECRET`; whoever holds that can compute any of them with
 * `--print-credentials`, which is opt-in precisely so the release hook's log does
 * not contain thirty-four working credentials.
 */

import 'reflect-metadata';
// First, before anything that can load `QueueModule` (TASK-108o).
import '../../script-mode/enter-script-mode.js';

import { NestFactory } from '@nestjs/core';
import {
  STAGING_ACCOUNTS,
  STAGING_SMOKE_ADMIN_KEY,
  STAGING_SMOKE_USER_KEY,
} from '@jeiger/contracts';

import { AppModule } from '../../../app.module.js';
import { stagingPasswordFor, stagingSeedSecretFrom } from '../staging-credentials.js';
import { assertStagingSeedAllowed } from '../staging-seed.guard.js';
import { StagingSeedFailedError, StagingSeedRegistry } from '../staging-seed.registry.js';
import type { StagingSeedResult } from '../staging-seed.registry.js';

/**
 * Print every account's password.
 *
 * Off by default. The Helm hook's logs are readable by anybody with
 * `kubectl logs`, and a release that printed the Super Admin's password into
 * them would make the Kubernetes audit trail the weakest part of the control.
 */
const PRINT_CREDENTIALS = process.argv.includes('--print-credentials');

/**
 * Refuse before touching anything — including before Nest opens a connection.
 *
 * The guard checks the environment and `stagingSeedSecretFrom` checks the secret,
 * and both run here rather than inside a contributor so that a misconfigured run
 * costs nothing and reports one clear reason.
 */
try {
  assertStagingSeedAllowed(process.env);
  stagingSeedSecretFrom(process.env);
} catch (error) {
  console.error(
    `db:seed:staging refused: ${error instanceof Error ? error.message : String(error)}`,
  );
  process.exit(1);
}

const context = await NestFactory.createApplicationContext(AppModule, {
  // This script's own lines are the output; Nest's boot chatter is not.
  logger: ['warn', 'error'],
});

try {
  const registry = context.get(StagingSeedRegistry);
  const names = registry.registered();
  console.log(`db:seed:staging: ${String(names.length)} contributor(s): ${names.join(', ')}`);

  const results = await registry.seedAll();
  report(results);
  printAccounts();
  console.log('db:seed:staging: done.');
} catch (error) {
  if (error instanceof StagingSeedFailedError) {
    // What had already been written, before the failure — because "it stopped at
    // `business`" is only actionable next to "and these four had already run".
    report(error.completed);
    console.error(`\ndb:seed:staging FAILED in "${error.contributor}": ${error.message}`);
    console.error(
      'Every contributor is idempotent, so fix the cause and run it again; what is above is done.',
    );
  } else {
    console.error(
      `db:seed:staging failed: ${error instanceof Error ? (error.stack ?? error.message) : String(error)}`,
    );
  }
  process.exitCode = 1;
} finally {
  await context.close();
}

function report(results: readonly StagingSeedResult[]): void {
  if (results.length === 0) {
    console.log('db:seed:staging: nothing ran.');
    return;
  }

  console.log('');
  for (const result of results) {
    const rows = Object.entries(result.written)
      .map(([table, count]) => `${table}=${String(count)}`)
      .join(' ');
    console.log(`  ${result.name.padEnd(14)} ${String(result.durationMs).padStart(6)}ms  ${rows}`);
    for (const [subject, reason] of Object.entries(result.deferred)) {
      // Deferred work is printed at the same prominence as the counts, not
      // hidden behind a verbose flag: an environment with a gap somebody has to
      // know about is the reason this field exists.
      console.log(`    · deferred: ${subject} — ${reason}`);
    }
  }
  console.log('');
}

/**
 * The account table.
 *
 * The two smoke keys are marked, because the next thing whoever runs this needs
 * is which two accounts `infra/release/smoke.sh` signs in as.
 */
function printAccounts(): void {
  const secret = stagingSeedSecretFrom(process.env);
  console.log(`  ${String(STAGING_ACCOUNTS.length)} account(s):`);

  for (const account of STAGING_ACCOUNTS) {
    const marker =
      account.key === STAGING_SMOKE_USER_KEY
        ? ' ← SMOKE_USER'
        : account.key === STAGING_SMOKE_ADMIN_KEY
          ? ' ← SMOKE_ADMIN'
          : '';
    const credential = PRINT_CREDENTIALS ? `  ${stagingPasswordFor(secret, account.key)}` : '';
    console.log(
      `    ${account.email.padEnd(44)} ${(account.role ?? '—').padEnd(28)}${credential}${marker}`,
    );
  }

  if (!PRINT_CREDENTIALS) {
    console.log(
      '\n  Passwords are derived from STAGING_SEED_SECRET and are not printed. ' +
        'Pass --print-credentials to a run whose output you control.',
    );
  }
  console.log('');
}
