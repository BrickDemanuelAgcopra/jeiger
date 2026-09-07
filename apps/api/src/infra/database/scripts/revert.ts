/**
 * `pnpm --filter api db:migrate:revert` — undo the most recently applied migration.
 *
 * One at a time, deliberately: reverting a batch is how a mistyped command
 * becomes data loss, and the guard in `migration-target.guard.ts` only protects
 * against the wrong *database*, not the wrong number of steps.
 *
 * The bookkeeping table is read either side of the call rather than trusting
 * `undoLastMigration`, which resolves the same way whether it reverted
 * something or found nothing to revert. Reporting "reverted the most recent
 * migration" when nothing happened is exactly the kind of false confirmation
 * that sends someone looking for a problem in the wrong place.
 */

import type { DataSource } from 'typeorm';

import { runDatabaseCli } from './run-cli.js';

async function appliedMigrationNames(dataSource: DataSource): Promise<string[]> {
  try {
    const rows: { name: string }[] = await dataSource.query(
      'SELECT name FROM migrations ORDER BY timestamp',
    );
    return rows.map((row) => row.name);
  } catch {
    // The table does not exist yet, which is itself an answer: nothing applied.
    return [];
  }
}

await runDatabaseCli('db:migrate:revert', async (dataSource) => {
  const before = await appliedMigrationNames(dataSource);
  await dataSource.undoLastMigration({ transaction: 'each' });
  const after = new Set(await appliedMigrationNames(dataSource));

  const reverted = before.filter((name) => !after.has(name));
  if (reverted.length === 0) {
    console.log('db:migrate:revert: nothing to revert.');
    return;
  }
  for (const name of reverted) console.log(`db:migrate:revert: reverted ${name}`);
});
