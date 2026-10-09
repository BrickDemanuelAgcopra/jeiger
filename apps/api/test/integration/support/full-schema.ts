/**
 * The whole schema, from every file in `src/migrations`, on the suite's database.
 *
 * For a suite that boots `AppModule` itself (`createApp`) rather than one
 * module: since TASK-107a every request but the probes reads `feature_flags`
 * (`BrandContextMiddleware` asks `white_label`), so a database without the
 * schema answers every request 500. Importing every migration rather than
 * hand-listing them is the rule the other all-migrations suites follow (P57).
 */

import { readdirSync } from 'node:fs';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';

import { DataSource, type MigrationInterface } from 'typeorm';

import { dataSourceOptionsFrom } from '../../../src/infra/database/data-source.options.js';

const MIGRATIONS_DIR = join(import.meta.dirname, '../../../src/migrations');

async function allMigrations(): Promise<MigrationInterface[]> {
  const files = readdirSync(MIGRATIONS_DIR)
    .filter((name) => /^\d+-.+\.ts$/u.test(name))
    .toSorted();
  const migrations: MigrationInterface[] = [];
  for (const file of files) {
    // oxlint-disable-next-line no-await-in-loop -- in order, once
    const module = (await import(pathToFileURL(join(MIGRATIONS_DIR, file)).href)) as Record<
      string,
      unknown
    >;
    for (const exported of Object.values(module)) {
      if (typeof exported === 'function' && /\d{13}$/u.test(exported.name)) {
        migrations.push(new (exported as new () => MigrationInterface)());
      }
    }
  }
  return migrations;
}

/** Drops `public`, then applies every migration in order. */
export async function applyFullSchema(): Promise<void> {
  const dataSource = new DataSource(
    dataSourceOptionsFrom({
      DATABASE_URL: process.env['DATABASE_URL'] ?? '',
      DATABASE_POOL_MAX: 2,
      OTEL_SERVICE_NAME: 'jeiger-api-integration',
    }),
  );
  await dataSource.initialize();
  try {
    await dataSource.query('DROP SCHEMA public CASCADE; CREATE SCHEMA public');
    await dataSource.query('CREATE EXTENSION IF NOT EXISTS postgis');
    const runner = dataSource.createQueryRunner();
    try {
      // oxlint-disable-next-line no-await-in-loop -- migrations run in order
      for (const migration of await allMigrations()) await migration.up(runner);
    } finally {
      await runner.release();
    }
  } finally {
    await dataSource.destroy();
  }
}
