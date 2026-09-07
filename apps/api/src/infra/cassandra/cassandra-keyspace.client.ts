/**
 * The only way domain code issues CQL (ADR-002).
 *
 * Two properties this class exists to guarantee, both of which are lost the
 * moment a module holds the driver's `Client` directly:
 *
 *  1. **Every statement is prepared and parameter-bound.** `prepare: true` is
 *     applied last on every path, so a caller cannot switch it off even by
 *     passing `{ prepare: false }`. That is what makes CQL injection
 *     unreachable rather than merely discouraged — CLAUDE.md lists
 *     "string-built SQL/CQL" among the absolute prohibitions.
 *  2. **No DDL.** Schema changes go through `CqlMigrationRunner`, which holds
 *     the raw client. There is no method here that can create or drop a table.
 *
 * `params` is `readonly unknown[]` rather than the driver's `any[]`: a caller
 * that wants to interpolate a value has to bind it.
 */

import type { QueryOptions } from 'cassandra-driver';

import type {
  CassandraBatchStatement,
  CassandraDriverClient,
  CassandraResultSet,
  CassandraRow,
} from './cassandra.types.js';

/** Per-call options a caller may set. `prepare` is deliberately absent. */
export type CassandraCallOptions = Omit<QueryOptions, 'prepare'>;

export class CassandraKeyspaceClient {
  constructor(
    private readonly client: CassandraDriverClient,
    readonly keyspace: string,
  ) {}

  /**
   * Run one statement.
   *
   * @param cql A statement with `?` placeholders — never interpolated values.
   * @param params Values bound to those placeholders, in order.
   */
  execute(
    cql: string,
    params: readonly unknown[] = [],
    options: CassandraCallOptions = {},
  ): Promise<CassandraResultSet> {
    return this.client.execute(cql, params, { ...options, prepare: true });
  }

  /** Convenience for the common "read some rows" case. */
  async rows(
    cql: string,
    params: readonly unknown[] = [],
    options: CassandraCallOptions = {},
  ): Promise<readonly CassandraRow[]> {
    const result = await this.execute(cql, params, options);
    return result.rows ?? [];
  }

  /** The first row, or `undefined`. */
  async firstRow(
    cql: string,
    params: readonly unknown[] = [],
    options: CassandraCallOptions = {},
  ): Promise<CassandraRow | undefined> {
    const [row] = await this.rows(cql, params, options);
    return row;
  }

  /**
   * Run several statements together.
   *
   * Unlogged by default. A Cassandra logged batch buys atomicity across
   * partitions at a real coordinator cost, and the writes this codebase batches
   * — a swipe and its counter, a game log line and its index — share a
   * partition key or do not need atomicity. A caller that genuinely needs the
   * guarantee passes `{ logged: true }` and should say why.
   */
  batch(
    statements: readonly CassandraBatchStatement[],
    options: CassandraCallOptions = {},
  ): Promise<CassandraResultSet> {
    return this.client.batch(
      statements.map((statement) => ({ query: statement.query, params: [...statement.params] })),
      { logged: false, ...options, prepare: true },
    );
  }
}
