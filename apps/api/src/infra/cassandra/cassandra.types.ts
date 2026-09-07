/**
 * The slice of `cassandra-driver` this codebase depends on.
 *
 * Declared as a narrow port for the same reason as the Redis one: a unit test
 * proving "every path sets `prepare: true`" should not have to construct the
 * driver's whole `Client`. `test/infra/cassandra.types.test.ts` asserts that
 * the real `Client` satisfies it.
 */

import type { QueryOptions, types } from 'cassandra-driver';

export type CassandraResultSet = types.ResultSet;
export type CassandraRow = types.Row;

/** One statement in a batch: the CQL and its bound values. */
export interface CassandraBatchStatement {
  readonly query: string;
  readonly params: readonly unknown[];
}

/**
 * The same thing as the driver wants it.
 *
 * The driver's own signature takes mutable arrays, and a `readonly` array is
 * not assignable to a mutable one in either direction — so the public type
 * above stays `readonly` (callers should not be handed something they can
 * mutate) and the wrapper copies at the boundary.
 */
export interface CassandraDriverBatchStatement {
  query: string;
  params: unknown[];
}

/** What {@link CassandraKeyspaceClient} needs from the driver. */
export interface CassandraDriverClient {
  execute(
    query: string,
    params?: readonly unknown[],
    options?: QueryOptions,
  ): Promise<CassandraResultSet>;
  batch(
    queries: CassandraDriverBatchStatement[],
    options?: QueryOptions,
  ): Promise<CassandraResultSet>;
  connect(): Promise<void>;
  shutdown(): Promise<void>;
}
