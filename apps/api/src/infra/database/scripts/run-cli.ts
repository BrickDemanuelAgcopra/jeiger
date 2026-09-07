/**
 * The shell every `db:*` script shares: build, connect, act, close, report.
 *
 * Centralised because the part that is easy to get wrong is not the migration
 * call — it is closing the pool on the failure path. A script that throws
 * without destroying the `DataSource` leaves an open connection and a Node
 * process that never exits, which in CI looks like a hung job rather than a
 * failed migration.
 */

import type { DataSource } from 'typeorm';

import { createStandaloneDataSource } from './standalone-data-source.js';

export async function runDatabaseCli(
  label: string,
  action: (dataSource: DataSource) => Promise<void>,
): Promise<void> {
  let dataSource: DataSource | undefined;
  try {
    dataSource = createStandaloneDataSource();
    await dataSource.initialize();
    await action(dataSource);
  } catch (error) {
    console.error(`${label} failed: ${error instanceof Error ? error.message : String(error)}`);
    if (error instanceof Error && error.cause) console.error(error.cause);
    process.exitCode = 1;
  } finally {
    if (dataSource?.isInitialized) await dataSource.destroy();
  }
}
