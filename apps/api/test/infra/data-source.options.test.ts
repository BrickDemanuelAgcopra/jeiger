/**
 * The TypeORM connection options.
 *
 * ADR-001 forbids `synchronize` in every environment, so the first test is the
 * one that matters: there is no input to this builder that turns it on.
 */

import { describe, expect, it } from 'vitest';

import {
  dataSourceOptionsFrom,
  defaultMigrationsGlob,
  type DataSourceEnv,
} from '../../src/infra/database/data-source.options.js';

/** `DataSourceOptions` is a union over every driver; only postgres has `url`. */
function urlOf(options: ReturnType<typeof dataSourceOptionsFrom>): string {
  return (options as { url?: string }).url ?? '';
}

const env: DataSourceEnv = {
  DATABASE_URL: 'postgresql://jeiger_api:pw@127.0.0.1:5432/jeiger',
  DATABASE_POOL_MAX: 20,
  OTEL_SERVICE_NAME: 'jeiger-api-core',
};

describe('dataSourceOptionsFrom', () => {
  it('never enables synchronize (ADR-001)', () => {
    expect(dataSourceOptionsFrom(env).synchronize).toBe(false);
  });

  it('never runs migrations on launch', () => {
    // Several replicas booting at once would race each other for the lock.
    expect(dataSourceOptionsFrom(env).migrationsRun).toBe(false);
  });

  it('names the bookkeeping table `migrations`', () => {
    expect(dataSourceOptionsFrom(env).migrationsTableName).toBe('migrations');
  });

  it('runs each migration in its own transaction', () => {
    expect(dataSourceOptionsFrom(env).migrationsTransactionMode).toBe('each');
  });

  it('carries the url, pool bound and application name through', () => {
    const options = dataSourceOptionsFrom(env);

    expect(options).toMatchObject({
      type: 'postgres',
      url: env.DATABASE_URL,
      poolSize: 20,
      applicationName: 'jeiger-api-core',
    });
  });

  it('passes the pool floor and idle timeout through to pg-pool (TASK-169e)', () => {
    const options = dataSourceOptionsFrom({
      ...env,
      DATABASE_POOL_MIN: 2,
      DATABASE_POOL_IDLE_TIMEOUT_MS: 60_000,
    });

    expect(options).toMatchObject({ extra: { min: 2, idleTimeoutMillis: 60_000 } });
  });

  it('never asks for a floor above the pool bound', () => {
    const options = dataSourceOptionsFrom({ ...env, DATABASE_POOL_MAX: 1, DATABASE_POOL_MIN: 2 });

    expect(options).toMatchObject({ extra: { min: 1 } });
  });

  it("leaves pg-pool's own defaults when neither is given", () => {
    expect((dataSourceOptionsFrom(env) as { extra: object }).extra).toEqual({});
  });

  it('logs schema and migration activity but never queries or their parameters', () => {
    // A logged query carries its bound values, and those values are the user's
    // email, phone and tokens. pino's redaction keys on field names and cannot
    // reach into a positional parameter array.
    const { logging } = dataSourceOptionsFrom(env);

    expect(logging).toEqual(['warn', 'migration', 'schema']);
    expect(logging).not.toContain('query');
    expect(logging).not.toContain('error');
  });

  it('omits ssl entirely when no CA is supplied', () => {
    expect(dataSourceOptionsFrom(env)).not.toHaveProperty('ssl');
  });

  it('verifies the server certificate when a CA is supplied', () => {
    const options = dataSourceOptionsFrom(env, { caCertificate: '---CA---' });

    expect(options).toMatchObject({ ssl: { ca: '---CA---', rejectUnauthorized: true } });
  });

  it('drops sslmode from the url when it supplies a CA', () => {
    // `pg` parses `sslmode` out of the connection string and the result
    // *replaces* the `ssl` object rather than merging, so the CA would be
    // discarded and the connection would fail with "unable to verify the first
    // certificate" — while the URL asked for the strictest mode there is.
    const options = dataSourceOptionsFrom(
      { ...env, DATABASE_URL: `${env.DATABASE_URL}?sslmode=verify-full` },
      { caCertificate: '---CA---' },
    );

    expect(urlOf(options)).not.toContain('sslmode');
    expect(options).toMatchObject({ ssl: { ca: '---CA---' } });
  });

  it('leaves sslmode alone when no CA is supplied', () => {
    // Then the URL is the only statement about TLS there is — a managed
    // database whose CA is already in the system trust store needs it.
    const url = `${env.DATABASE_URL}?sslmode=require`;

    expect(urlOf(dataSourceOptionsFrom({ ...env, DATABASE_URL: url }))).toContain(
      'sslmode=require',
    );
  });

  it('defaults to the compiled migrations folder', () => {
    expect(dataSourceOptionsFrom(env).migrations).toEqual([defaultMigrationsGlob()]);
  });

  it('takes an explicit migrations location, which is how tests use a fixture set', () => {
    const options = dataSourceOptionsFrom(env, { migrations: ['/tmp/fixture/*.js'] });

    expect(options.migrations).toEqual(['/tmp/fixture/*.js']);
  });
});

describe('defaultMigrationsGlob', () => {
  it('points at the compiled migrations folder', () => {
    expect(defaultMigrationsGlob()).toMatch(/\/migrations\/\*\.js$/u);
  });

  it('uses forward slashes, because TypeORM matches the path as a glob', () => {
    // On Windows a backslash is a glob escape character, not a separator, so an
    // un-normalised path silently matches nothing.
    expect(defaultMigrationsGlob()).not.toContain('\\');
  });

  it('is absolute, so the CLI finds migrations from any working directory', () => {
    // The Helm pre-deploy job runs from the image's working directory, not the
    // repository's.
    expect(defaultMigrationsGlob()).toMatch(/^(\/|[A-Za-z]:\/)/u);
  });
});
