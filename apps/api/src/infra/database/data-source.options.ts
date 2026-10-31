/**
 * The one place `apps/api` decides how it connects to PostgreSQL + PostGIS.
 *
 * Pure: it reads no files and touches no environment, so the properties that
 * matter — `synchronize` is off, the migrations table is called `migrations`,
 * the pool is bounded — are asserted by a unit test rather than trusted
 * (`test/infra/data-source.options.test.ts`).
 *
 * ADR-001 forbids `synchronize` in *every* environment including tests, which
 * is why it is written here as a literal `false` rather than derived from
 * `NODE_ENV`: there is no value of any variable that can turn it on.
 */

import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

import type { DataSourceOptions } from 'typeorm';

import { ENTITIES } from './entity-registry.js';

/** The environment slice this builder reads. A subset of `ApiEnv`. */
export interface DataSourceEnv {
  readonly DATABASE_URL: string;
  readonly DATABASE_POOL_MAX: number;
  /** Optional so a test or script can leave the pool at pg-pool's own defaults. */
  readonly DATABASE_POOL_MIN?: number;
  readonly DATABASE_POOL_IDLE_TIMEOUT_MS?: number;
  readonly OTEL_SERVICE_NAME: string;
}

export interface DataSourceOverrides {
  /**
   * Contents of the CA that signed the server certificate, so the connection
   * can verify the server rather than merely encrypt to it. Read by the caller
   * (`readCaCertificate`) to keep this function free of I/O.
   */
  readonly caCertificate?: string;
  /** Where migration files live. Tests point this at a fixture directory. */
  readonly migrations?: readonly string[];
  /**
   * Entity classes. Overridden only by a test that wants a DataSource carrying
   * no metadata at all — the default is the whole registry, because a partial
   * entity list is how a migration ends up generated against half a schema.
   */
  readonly entities?: DataSourceOptions['entities'];
}

/**
 * Migrations compile to `dist/migrations/*.js`; this file compiles to
 * `dist/infra/database/`. Resolving from `import.meta.url` rather than
 * `process.cwd()` means `db:migrate` finds them whatever directory it is run
 * from — including the Helm pre-deploy job, whose working directory is the
 * image's, not the repo's.
 *
 * Separators are normalised because TypeORM matches migration paths as globs
 * and a Windows backslash is a glob escape character, not a separator.
 */
const WINDOWS_SEPARATOR = /\\/gu;

export function defaultMigrationsGlob(): string {
  const here = dirname(fileURLToPath(import.meta.url));
  return resolve(here, '../../migrations/*.js').replaceAll(WINDOWS_SEPARATOR, '/');
}

/**
 * Removes `sslmode` from a connection URL.
 *
 * `pg` parses `sslmode` out of the connection string and the result *replaces*
 * the `ssl` option object rather than merging with it — so a URL ending
 * `?sslmode=verify-full` combined with `ssl: { ca }` verifies against the
 * system trust store, does not find our CA, and fails with "unable to verify
 * the first certificate". The failure is confusing precisely because the URL
 * asked for the strictest mode there is.
 *
 * When a CA is supplied it is the stronger statement, so the URL's `sslmode` is
 * dropped and `{ ca, rejectUnauthorized: true }` governs instead. Node's TLS
 * checks the server name as well as the chain, which is what `verify-full`
 * means. With no CA nothing is stripped and the URL still decides — a managed
 * database whose CA is already in the system trust store needs exactly that.
 */
export function withoutSslMode(url: string): string {
  const parsed = new URL(url);
  parsed.searchParams.delete('sslmode');
  return parsed.toString();
}

export function dataSourceOptionsFrom(
  env: DataSourceEnv,
  overrides: DataSourceOverrides = {},
): DataSourceOptions {
  const caCertificate = overrides.caCertificate;

  return {
    type: 'postgres',
    url: caCertificate ? withoutSslMode(env.DATABASE_URL) : env.DATABASE_URL,

    // ADR-001. Not configurable, not environment-dependent.
    synchronize: false,
    // Migrations run from the CLI and the pre-deploy job, never from a booting
    // pod: with several replicas, "run on launch" is several concurrent
    // migrations racing for the same lock.
    migrationsRun: false,
    migrations: [...(overrides.migrations ?? [defaultMigrationsGlob()])],
    migrationsTableName: 'migrations',
    // Each migration in its own transaction, so a failure half-way through a
    // batch leaves the earlier ones applied and recorded rather than silently
    // rolled back while the process reports partial progress.
    migrationsTransactionMode: 'each',

    // The composition root's list (`entity-registry.ts`). Metadata is built
    // during `initialize()`, so this must be complete before the first connect.
    entities: overrides.entities ?? [...ENTITIES],

    poolSize: env.DATABASE_POOL_MAX,
    // Handed to pg-pool as is (TypeORM's PostgresDriver.createPool spreads
    // `extra` over `{ max: poolSize }`). pg-pool closes a connection idle for
    // `idleTimeoutMillis` (10 s by default) only while it holds more than
    // `min`, and never opens one ahead of need. Without these, a readiness
    // probe every 10 s kept finding the pool empty and paid DNS, TCP, TLS and
    // SCRAM each time; under the 2026-10-29 host stalls that broke its 2 s
    // budget (TASK-169e). `min` cannot exceed `max`.
    extra: {
      ...(env.DATABASE_POOL_MIN === undefined
        ? {}
        : { min: Math.min(env.DATABASE_POOL_MIN, env.DATABASE_POOL_MAX) }),
      ...(env.DATABASE_POOL_IDLE_TIMEOUT_MS === undefined
        ? {}
        : { idleTimeoutMillis: env.DATABASE_POOL_IDLE_TIMEOUT_MS }),
    },
    // Shows up in `pg_stat_activity`, which is the first place anyone looks
    // when a connection count or a lock is unexplained.
    applicationName: env.OTEL_SERVICE_NAME,

    ...(caCertificate ? { ssl: { ca: caCertificate, rejectUnauthorized: true } } : {}),

    // Deliberately *not* 'query' or 'error': TypeORM logs the statement with
    // its bound parameters, and those parameters are the user's email, phone
    // and tokens. pino's redaction paths key on field names and cannot reach
    // into a positional parameter array, so the only safe setting is to not
    // produce the line. Query failures still reach the exception filter, which
    // answers `internal_error` and logs the error without the parameters.
    logging: ['warn', 'migration', 'schema'],
  };
}
