/**
 * `pnpm --filter api db:migrate` — apply every pending migration.
 *
 * On a fresh database with no migration files this creates the `migrations`
 * bookkeeping table and nothing else, which is the acceptance criterion for
 * P05: the schema itself arrives with the modules that own it.
 */

import { runDatabaseCli } from './run-cli.js';

await runDatabaseCli('db:migrate', async (dataSource) => {
  const applied = await dataSource.runMigrations({ transaction: 'each' });
  if (applied.length === 0) {
    console.log('db:migrate: no pending migrations; the `migrations` table is up to date.');
    return;
  }
  for (const migration of applied) console.log(`db:migrate: applied ${migration.name}`);
});
