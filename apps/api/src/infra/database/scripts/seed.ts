/* oxlint-disable no-await-in-loop -- seeders run in registration order because a
   later one may depend on rows an earlier one inserted. */
/**
 * `pnpm --filter api db:seed` — insert reference data.
 *
 * The registry is empty today and that is not an oversight: seed data belongs
 * to the module that owns the table, so the `config` catalogue (P07), the
 * feature-key matrix (P14) and the taxonomy catalogs (P16) each add their
 * seeder here when they add their schema. Seeding rows for tables that do not
 * exist yet would be inventing requirements.
 *
 * Every seeder must be idempotent — `db:seed` is run repeatedly against the
 * same local database and as a post-deploy step in staging.
 */

import type { DataSource } from 'typeorm';

import { runDatabaseCli } from './run-cli.js';

export interface Seeder {
  readonly name: string;
  run(dataSource: DataSource): Promise<void>;
}

export const SEEDERS: readonly Seeder[] = [];

await runDatabaseCli('db:seed', async (dataSource) => {
  if (SEEDERS.length === 0) {
    console.log('db:seed: no seeders registered yet.');
    return;
  }
  for (const seeder of SEEDERS) {
    await seeder.run(dataSource);
    console.log(`db:seed: ran ${seeder.name}`);
  }
});
