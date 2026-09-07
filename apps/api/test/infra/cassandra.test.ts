/**
 * The Cassandra access layer (ADR-002).
 *
 * The property that matters most is negative: there is no way to reach the
 * driver from `CassandraKeyspaceClient` without `prepare: true`, and no way to
 * issue DDL through it at all. Everything else here is the CQL migration
 * runner, which is the one place unprepared statements are legitimate.
 */

import { mkdtemp, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { describe, expect, it, vi } from 'vitest';

import { CassandraKeyspaceClient } from '../../src/infra/cassandra/cassandra-keyspace.client.js';
import {
  CASSANDRA_KEYSPACES,
  CASSANDRA_KEYSPACE_ENV_KEYS,
  CQL_MIGRATIONS_TABLE,
} from '../../src/infra/cassandra/cassandra.constants.js';
import { CassandraHealthIndicator } from '../../src/infra/cassandra/cassandra.health.js';
import {
  assertValidKeyspaceName,
  type CassandraService,
} from '../../src/infra/cassandra/cassandra.service.js';
import type {
  CassandraDriverClient,
  CassandraResultSet,
} from '../../src/infra/cassandra/cassandra.types.js';
import {
  CqlMigrationRunner,
  loadCqlMigrations,
  splitCqlStatements,
} from '../../src/infra/cassandra/cql-migration.runner.js';
import { healthIndicatorService } from './support/health.js';

function resultSet(rows: Record<string, unknown>[] = []): CassandraResultSet {
  return { rows } as unknown as CassandraResultSet;
}

function fakeClient(execute = vi.fn().mockResolvedValue(resultSet())): CassandraDriverClient {
  return {
    execute,
    batch: vi.fn().mockResolvedValue(resultSet()),
    connect: vi.fn().mockResolvedValue(undefined),
    shutdown: vi.fn().mockResolvedValue(undefined),
  };
}

describe('keyspace constants', () => {
  it('maps every keyspace to an env key', () => {
    for (const keyspace of CASSANDRA_KEYSPACES) {
      expect(CASSANDRA_KEYSPACE_ENV_KEYS[keyspace]).toMatch(/^CASSANDRA_KEYSPACE_/u);
    }
  });

  it('has no duplicate env keys', () => {
    const keys = Object.values(CASSANDRA_KEYSPACE_ENV_KEYS);

    expect(new Set(keys).size).toBe(keys.length);
  });
});

describe('assertValidKeyspaceName', () => {
  it.each(['jeiger_core', 'jeiger_analytics', 'a'])('accepts %s', (name) => {
    expect(assertValidKeyspaceName(name)).toBe(name);
  });

  it.each(['Jeiger', '1core', 'core;DROP KEYSPACE x', 'core-1', ''])('rejects %s', (name) => {
    // Keyspace names are interpolated into CQL because CQL cannot bind an
    // identifier, so this regex is the only thing standing between a bad
    // deployment value and a malformed — or worse — statement.
    expect(() => assertValidKeyspaceName(name)).toThrow(/not a valid Cassandra keyspace name/u);
  });
});

describe('CassandraKeyspaceClient', () => {
  it('prepares every statement', async () => {
    const execute = vi.fn().mockResolvedValue(resultSet());
    const client = new CassandraKeyspaceClient(fakeClient(execute), 'jeiger_core');

    await client.execute('SELECT * FROM t WHERE id = ?', ['x']);

    expect(execute).toHaveBeenCalledWith(
      'SELECT * FROM t WHERE id = ?',
      ['x'],
      expect.objectContaining({ prepare: true }),
    );
  });

  it('cannot be talked out of preparing', async () => {
    const execute = vi.fn().mockResolvedValue(resultSet());
    const client = new CassandraKeyspaceClient(fakeClient(execute), 'jeiger_core');

    // `prepare` is not in `CassandraCallOptions`, so this is a compile error in
    // real code; the cast reproduces what a determined caller would try.
    await client.execute('SELECT 1', [], { prepare: false } as never);

    expect(execute.mock.calls[0]?.[2]).toMatchObject({ prepare: true });
  });

  it('defaults params to an empty list rather than undefined', async () => {
    const execute = vi.fn().mockResolvedValue(resultSet());
    const client = new CassandraKeyspaceClient(fakeClient(execute), 'jeiger_core');

    await client.execute('SELECT 1');

    expect(execute.mock.calls[0]?.[1]).toEqual([]);
  });

  it('returns rows, and an empty list when the driver reports none', async () => {
    const withRows = new CassandraKeyspaceClient(
      fakeClient(vi.fn().mockResolvedValue(resultSet([{ id: 'a' }]))),
      'jeiger_core',
    );
    const withNull = new CassandraKeyspaceClient(
      fakeClient(vi.fn().mockResolvedValue({ rows: null } as unknown as CassandraResultSet)),
      'jeiger_core',
    );

    await expect(withRows.rows('SELECT 1')).resolves.toEqual([{ id: 'a' }]);
    await expect(withNull.rows('SELECT 1')).resolves.toEqual([]);
  });

  it('returns the first row, or undefined', async () => {
    const client = new CassandraKeyspaceClient(
      fakeClient(vi.fn().mockResolvedValue(resultSet([{ id: 'a' }, { id: 'b' }]))),
      'jeiger_core',
    );

    await expect(client.firstRow('SELECT 1')).resolves.toEqual({ id: 'a' });
  });

  it('batches unlogged by default, prepared, and copies the params', async () => {
    const driver = fakeClient();
    const client = new CassandraKeyspaceClient(driver, 'jeiger_core');

    await client.batch([{ query: 'INSERT INTO t (id) VALUES (?)', params: ['x'] }]);

    expect(driver.batch).toHaveBeenCalledWith(
      [{ query: 'INSERT INTO t (id) VALUES (?)', params: ['x'] }],
      expect.objectContaining({ logged: false, prepare: true }),
    );
  });

  it('lets a caller ask for a logged batch when it genuinely needs atomicity', async () => {
    const driver = fakeClient();
    const client = new CassandraKeyspaceClient(driver, 'jeiger_core');

    await client.batch([{ query: 'INSERT INTO t (id) VALUES (?)', params: ['x'] }], {
      logged: true,
    });

    expect(driver.batch).toHaveBeenCalledWith(
      expect.anything(),
      expect.objectContaining({ logged: true }),
    );
  });
});

describe('splitCqlStatements', () => {
  it('splits on semicolons and trims', () => {
    expect(splitCqlStatements('CREATE TABLE a (id text PRIMARY KEY);\n\nDROP TABLE b;\n')).toEqual([
      'CREATE TABLE a (id text PRIMARY KEY)',
      'DROP TABLE b',
    ]);
  });

  it('ignores a semicolon inside a line comment', () => {
    // Otherwise the comment would terminate the statement it documents.
    expect(splitCqlStatements('-- drop it; really\nCREATE TABLE a (id text);')).toEqual([
      'CREATE TABLE a (id text)',
    ]);
    expect(splitCqlStatements('// note; here\nCREATE TABLE a (id text);')).toEqual([
      'CREATE TABLE a (id text)',
    ]);
  });

  it('produces nothing from a file that is only comments or whitespace', () => {
    expect(splitCqlStatements('-- nothing to do\n\n   \n')).toEqual([]);
  });
});

describe('loadCqlMigrations', () => {
  it('returns nothing when the directory does not exist', async () => {
    await expect(loadCqlMigrations(join(tmpdir(), 'jeiger-no-such-dir-9f2a'))).resolves.toEqual([]);
  });

  it('orders files by name and derives the id from the filename', async () => {
    const directory = await mkdtemp(join(tmpdir(), 'jeiger-cql-'));
    await writeFile(join(directory, '0002-b.cql'), 'CREATE TABLE b (id text PRIMARY KEY);');
    await writeFile(join(directory, '0001-a.cql'), 'CREATE TABLE a (id text PRIMARY KEY);');
    await writeFile(join(directory, 'notes.txt'), 'ignored');

    const migrations = await loadCqlMigrations(directory);

    expect(migrations.map((migration) => migration.id)).toEqual(['0001-a', '0002-b']);
  });
});

describe('CqlMigrationRunner', () => {
  it('does nothing at all when there are no migration files', async () => {
    const driver = fakeClient();

    await expect(
      new CqlMigrationRunner(driver).run('jeiger_core', join(tmpdir(), 'jeiger-none-1a2b')),
    ).resolves.toEqual([]);
    // Not even the bookkeeping table: a keyspace with no migrations should not
    // acquire one as a side effect of the runner having been called.
    expect(driver.execute).not.toHaveBeenCalled();
  });

  it('creates the bookkeeping table, applies pending files and records them', async () => {
    const directory = await mkdtemp(join(tmpdir(), 'jeiger-cql-'));
    await writeFile(
      join(directory, '0001-a.cql'),
      'CREATE TABLE a (id text PRIMARY KEY);\nCREATE TABLE b (id text PRIMARY KEY);',
    );

    const execute = vi.fn().mockResolvedValue(resultSet());
    const applied = await new CqlMigrationRunner(fakeClient(execute)).run('jeiger_core', directory);

    expect(applied).toEqual(['0001-a']);

    const statements = execute.mock.calls.map((call) => String(call[0]));
    expect(statements[0]).toContain(
      `CREATE TABLE IF NOT EXISTS jeiger_core.${CQL_MIGRATIONS_TABLE}`,
    );
    expect(statements).toContain('CREATE TABLE a (id text PRIMARY KEY)');
    expect(statements).toContain('CREATE TABLE b (id text PRIMARY KEY)');
    expect(statements.at(-1)).toContain(`INSERT INTO jeiger_core.${CQL_MIGRATIONS_TABLE}`);
  });

  it('skips migrations this keyspace has already applied', async () => {
    const directory = await mkdtemp(join(tmpdir(), 'jeiger-cql-'));
    await writeFile(join(directory, '0001-a.cql'), 'CREATE TABLE a (id text PRIMARY KEY);');
    await writeFile(join(directory, '0002-b.cql'), 'CREATE TABLE b (id text PRIMARY KEY);');

    const execute = vi.fn().mockImplementation((cql: string) => {
      if (cql.startsWith('SELECT id FROM')) return Promise.resolve(resultSet([{ id: '0001-a' }]));
      return Promise.resolve(resultSet());
    });

    await expect(
      new CqlMigrationRunner(fakeClient(execute)).run('jeiger_core', directory),
    ).resolves.toEqual(['0002-b']);
    expect(execute.mock.calls.map((call) => String(call[0]))).not.toContain(
      'CREATE TABLE a (id text PRIMARY KEY)',
    );
  });
});

/** The indicator only ever calls `driverFor`, so that is the whole fake. */
function serviceWith(client: CassandraDriverClient): CassandraService {
  return { driverFor: () => client } as unknown as CassandraService;
}

describe('CassandraHealthIndicator', () => {
  it('is up when system.local answers', async () => {
    const indicator = new CassandraHealthIndicator(
      serviceWith(fakeClient()),
      healthIndicatorService(),
    );

    await expect(indicator.check()).resolves.toEqual({
      cassandra: expect.objectContaining({ status: 'up' }),
    });
  });

  it('is down when the cluster rejects', async () => {
    const client = fakeClient(vi.fn().mockRejectedValue(new Error('NoHostAvailable')));
    const indicator = new CassandraHealthIndicator(serviceWith(client), healthIndicatorService());

    await expect(indicator.check()).resolves.toEqual({
      cassandra: expect.objectContaining({ status: 'down' }),
    });
  });
});
