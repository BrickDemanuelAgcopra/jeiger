/* oxlint-disable no-await-in-loop -- migrations and the statements inside them are
   applied in order; Cassandra DDL issued concurrently causes schema disagreement. */
/**
 * Applies CQL schema changes, one keyspace at a time.
 *
 * Cassandra has no equivalent of TypeORM's migration table, so this is the
 * bookkeeping: a `cql_migrations` table inside each keyspace recording which
 * files have been applied.
 *
 * Two deliberate differences from the relational runner:
 *
 *  - **No revert.** Cassandra DDL is not transactional and dropping a column
 *    destroys its data irrecoverably, so "undo the last migration" is not a
 *    safe operation to make one command away. Rolling back a bad schema change
 *    is a forward migration, written deliberately.
 *  - **Statements are not prepared.** DDL cannot be prepared, and it carries no
 *    user input — the CQL comes from files in the repository. This is the only
 *    place in the codebase that issues an unprepared statement, which is why
 *    the runner holds the driver client and `CassandraKeyspaceClient` does not
 *    expose a path to one.
 */

import { readdir, readFile } from 'node:fs/promises';
import { join } from 'node:path';

import { Logger } from '@nestjs/common';

import { CQL_MIGRATIONS_TABLE } from './cassandra.constants.js';
import type { CassandraDriverClient } from './cassandra.types.js';

export interface CqlMigrationFile {
  /** Sort key and identity, e.g. `0001-swipe-actions`. Taken from the filename. */
  readonly id: string;
  readonly statements: readonly string[];
}

/**
 * Split a `.cql` file into statements.
 *
 * Line comments (`--` and `//`) are stripped first so a semicolon inside one
 * cannot end a statement early. Cassandra has no dollar-quoting or `$$` bodies,
 * so a semicolon outside a comment is a terminator; strings containing one are
 * not a case DDL produces.
 */
export function splitCqlStatements(source: string): string[] {
  return source
    .split('\n')
    .map((line) => line.replace(/(--|\/\/).*$/u, ''))
    .join('\n')
    .split(';')
    .map((statement) => statement.trim())
    .filter((statement) => statement.length > 0);
}

/**
 * A migration written as TypeScript rather than as a `.cql` file.
 *
 * Both forms exist because both are right in different places. A `.cql` file is
 * the natural thing to hand a DBA, and {@link loadCqlMigrations} reads a
 * directory of them. But `infra/docker/api.Dockerfile` copies only `dist`, so a
 * `.cql` file next to the source would not be in the image — and a migration
 * the production container cannot apply is not a migration. The relational side
 * already resolves this the same way: TypeORM migrations are `.ts`.
 */
export interface CqlMigrationSource {
  /** Sort key and identity, e.g. `0001-notification-log`. */
  readonly id: string;
  /** CQL statements separated by `;`, split by {@link splitCqlStatements}. */
  readonly cql: string;
}

/** Turn the TypeScript form into the form the runner applies. */
export function toCqlMigrationFile(source: CqlMigrationSource): CqlMigrationFile {
  return { id: source.id, statements: splitCqlStatements(source.cql) };
}

/** Reads and orders the `.cql` files in a directory. Missing directory means no migrations. */
export async function loadCqlMigrations(directory: string): Promise<CqlMigrationFile[]> {
  let entries: string[];
  try {
    entries = await readdir(directory);
  } catch {
    return [];
  }

  const files = entries.filter((entry) => entry.endsWith('.cql')).toSorted();

  return Promise.all(
    files.map(async (file) => ({
      id: file.replace(/\.cql$/u, ''),
      statements: splitCqlStatements(await readFile(join(directory, file), 'utf8')),
    })),
  );
}

export class CqlMigrationRunner {
  private readonly logger = new Logger(CqlMigrationRunner.name);

  constructor(private readonly client: CassandraDriverClient) {}

  /**
   * Apply every migration this keyspace has not seen.
   *
   * @param source either a directory of `.cql` files or the migrations
   * themselves; see {@link CqlMigrationSource} for why both exist.
   * @returns the ids applied by this call, in order.
   */
  async run(keyspace: string, source: string | readonly CqlMigrationFile[]): Promise<string[]> {
    const migrations =
      typeof source === 'string' ? await loadCqlMigrations(source) : [...source].toSorted(byId);
    if (migrations.length === 0) return [];

    await this.ensureBookkeepingTable(keyspace);
    const applied = await this.appliedIds(keyspace);

    const pending = migrations.filter((migration) => !applied.has(migration.id));
    for (const migration of pending) {
      for (const statement of migration.statements) {
        await this.client.execute(statement);
      }
      await this.client.execute(
        `INSERT INTO ${keyspace}.${CQL_MIGRATIONS_TABLE} (id, applied_at) VALUES (?, ?)`,
        [migration.id, new Date()],
        { prepare: true },
      );
      this.logger.log(`Applied ${keyspace}/${migration.id}`);
    }

    return pending.map((migration) => migration.id);
  }

  private async ensureBookkeepingTable(keyspace: string): Promise<void> {
    await this.client.execute(
      `CREATE TABLE IF NOT EXISTS ${keyspace}.${CQL_MIGRATIONS_TABLE} ` +
        '(id text PRIMARY KEY, applied_at timestamp)',
    );
  }

  private async appliedIds(keyspace: string): Promise<Set<string>> {
    const result = await this.client.execute(
      `SELECT id FROM ${keyspace}.${CQL_MIGRATIONS_TABLE}`,
      [],
      { prepare: true },
    );
    return new Set((result.rows ?? []).map((row) => String(row['id'])));
  }
}

/** Migrations apply in id order whichever form they arrived in. */
function byId(left: CqlMigrationFile, right: CqlMigrationFile): number {
  return left.id.localeCompare(right.id);
}
