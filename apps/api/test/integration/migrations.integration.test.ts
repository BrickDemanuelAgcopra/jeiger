/**
 * The migration runner, against a real PostgreSQL + PostGIS (ADR-001).
 *
 * Two things a unit test cannot establish:
 *
 *  1. A bare `db:migrate` against an empty database creates the `migrations`
 *    bookkeeping table **and nothing else** — the P05 acceptance criterion. The
 *    schema arrives with the modules that own it, so anything else appearing
 *    here would mean something is creating tables outside a migration.
 *  2. A migration round-trips: `up` then `down` leaves the schema as it was and
 *    the bookkeeping row removed. That is the property `synchronize: false`
 *    exists to make possible, and it is only true if the runner and the
 *    transaction mode are wired correctly.
 *
 * The round-trip uses a fixture migration rather than a real one, because
 * `src/migrations` is deliberately empty at this point in the plan.
 */

import { mkdtemp, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { DataSource } from 'typeorm';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import { dataSourceOptionsFrom } from '../../src/infra/database/data-source.options.js';

const env = {
  DATABASE_URL: process.env['DATABASE_URL'] ?? '',
  DATABASE_POOL_MAX: 5,
  OTEL_SERVICE_NAME: 'jeiger-api-integration',
};

/**
 * A migration written to disk as ESM and loaded by TypeORM's glob.
 *
 * Authoring it here rather than importing a fixture module is deliberate: it
 * exercises the same path a generated migration takes — a compiled `.js` file
 * discovered by the glob — instead of a class handed to the DataSource
 * directly, which would skip exactly the part that breaks on Windows.
 */
const FIXTURE_MIGRATION = `
export class CreateProbeTable1788000000000 {
  name = 'CreateProbeTable1788000000000';

  async up(queryRunner) {
    await queryRunner.query('CREATE TABLE probe_table (id integer PRIMARY KEY)');
  }

  async down(queryRunner) {
    await queryRunner.query('DROP TABLE probe_table');
  }
}
`;

/**
 * PostGIS's own catalogue, which lives in `public` alongside the application's
 * tables.
 *
 * Excluded because these assertions are about what a *migration* creates, and
 * the extension is installed by the superuser at database init
 * (`infra/local/init/postgres/01-extensions.sql`) — it is present on every real
 * deployment and on any test run that has already touched
 * `geo.integration.test.ts`, and absent otherwise. Counting it would make the
 * suite's answer depend on file order.
 */
const POSTGIS_CATALOGUE = new Set(['geography_columns', 'geometry_columns', 'spatial_ref_sys']);

async function tableNames(dataSource: DataSource): Promise<string[]> {
  const rows: { table_name: string }[] = await dataSource.query(
    "SELECT table_name FROM information_schema.tables WHERE table_schema = 'public' ORDER BY table_name",
  );
  return rows.map((row) => row.table_name).filter((name) => !POSTGIS_CATALOGUE.has(name));
}

describe('database migrations', () => {
  let dataSource: DataSource | undefined;

  beforeEach(async () => {
    // Each test starts from an empty public schema, so "creates only the
    // migrations table" means what it says.
    const cleaner = new DataSource(dataSourceOptionsFrom(env, { migrations: [] }));
    await cleaner.initialize();
    await cleaner.query('DROP SCHEMA public CASCADE; CREATE SCHEMA public');
    await cleaner.destroy();
  });

  afterEach(async () => {
    if (dataSource?.isInitialized) await dataSource.destroy();
    dataSource = undefined;
  });

  it('connects to a PostGIS-capable database', async () => {
    dataSource = new DataSource(dataSourceOptionsFrom(env, { migrations: [] }));
    await dataSource.initialize();

    // GEO-1/GEO-2 depend on it, and a plain postgres image would pass every
    // other test in this file.
    const rows: { available: boolean }[] = await dataSource.query(
      "SELECT EXISTS (SELECT 1 FROM pg_available_extensions WHERE name = 'postgis') AS available",
    );
    expect(rows[0]?.available).toBe(true);
  });

  it('creates only the migrations table when there is nothing to apply', async () => {
    dataSource = new DataSource(dataSourceOptionsFrom(env, { migrations: [] }));
    await dataSource.initialize();

    await expect(dataSource.runMigrations({ transaction: 'each' })).resolves.toEqual([]);
    expect(await tableNames(dataSource)).toEqual(['migrations']);
  });

  it('never synchronizes the schema, whatever else it does', async () => {
    dataSource = new DataSource(dataSourceOptionsFrom(env, { migrations: [] }));
    await dataSource.initialize();

    expect(dataSource.options.synchronize).toBe(false);
  });

  it('round-trips a migration up and back down', async () => {
    const directory = await mkdtemp(join(tmpdir(), 'jeiger-migrations-'));
    await writeFile(join(directory, '1788000000000-CreateProbeTable.js'), FIXTURE_MIGRATION);

    dataSource = new DataSource(
      dataSourceOptionsFrom(env, {
        migrations: [join(directory, '*.js').replaceAll('\\', '/')],
      }),
    );
    await dataSource.initialize();

    const applied = await dataSource.runMigrations({ transaction: 'each' });
    expect(applied.map((migration) => migration.name)).toEqual(['CreateProbeTable1788000000000']);
    expect(await tableNames(dataSource)).toEqual(['migrations', 'probe_table']);

    await dataSource.undoLastMigration({ transaction: 'each' });

    expect(await tableNames(dataSource)).toEqual(['migrations']);
    const counted: { count: string }[] = await dataSource.query(
      'SELECT count(*)::text AS count FROM migrations',
    );
    // The bookkeeping row is removed too, so re-running applies it again rather
    // than believing it is already there.
    expect(counted[0]?.count).toBe('0');
  });

  it('is idempotent: a second run applies nothing', async () => {
    const directory = await mkdtemp(join(tmpdir(), 'jeiger-migrations-'));
    await writeFile(join(directory, '1788000000000-CreateProbeTable.js'), FIXTURE_MIGRATION);

    dataSource = new DataSource(
      dataSourceOptionsFrom(env, {
        migrations: [join(directory, '*.js').replaceAll('\\', '/')],
      }),
    );
    await dataSource.initialize();

    await dataSource.runMigrations({ transaction: 'each' });
    // Which is what makes the Helm pre-deploy job safe to run on every release.
    await expect(dataSource.runMigrations({ transaction: 'each' })).resolves.toEqual([]);
  });
});
