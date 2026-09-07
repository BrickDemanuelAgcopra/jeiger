/**
 * The four Cassandra keyspaces (ADR-002) and the env key naming each one.
 *
 * One keyspace per domain slice, with credentials scoped per role, so a bug or
 * a compromise in one deployable cannot read another domain's tables. The
 * mapping lives here rather than being spelled out at each call site, so
 * `for('game')` is a compile-time-checked way to say `jeiger_game`.
 */

/** PDD §5.1 assigns Cassandra the high-write time series; these are its slices. */
export type CassandraKeyspace = 'core' | 'social' | 'game' | 'analytics';

export const CASSANDRA_KEYSPACES = [
  'core',
  'social',
  'game',
  'analytics',
] as const satisfies readonly CassandraKeyspace[];

/** Which `ApiEnv` key holds each keyspace's name. */
export const CASSANDRA_KEYSPACE_ENV_KEYS = {
  core: 'CASSANDRA_KEYSPACE_CORE',
  social: 'CASSANDRA_KEYSPACE_SOCIAL',
  game: 'CASSANDRA_KEYSPACE_GAME',
  analytics: 'CASSANDRA_KEYSPACE_ANALYTICS',
} as const satisfies Record<CassandraKeyspace, string>;

/**
 * Bookkeeping table for the CQL migration runner, created inside each keyspace.
 *
 * Named to match the relational side's `migrations` table but not identical to
 * it, because the two are applied by different runners and confusing them while
 * debugging a partial deploy would be expensive.
 */
export const CQL_MIGRATIONS_TABLE = 'cql_migrations';
