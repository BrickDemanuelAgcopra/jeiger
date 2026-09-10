/**
 * Every CQL migration, grouped by keyspace.
 *
 * The Cassandra equivalent of `entity-registry.ts`: a composition root, and the
 * one place infra is allowed to know which modules have tables. A migration
 * that is written but not listed here is never applied, which fails as a
 * `table does not exist` on the first write rather than at boot — so adding a
 * file means adding it here, and `cql-migrations.test.ts` asserts that the ids
 * are unique and ordered.
 *
 * Keyed by the four ADR-002 keyspaces so the runner can be handed one keyspace's
 * migrations and nothing else; a keyspace with no migrations is simply absent.
 */

import type { CassandraKeyspace } from '../../infra/cassandra/cassandra.constants.js';
import {
  toCqlMigrationFile,
  type CqlMigrationFile,
  type CqlMigrationSource,
} from '../../infra/cassandra/cql-migration.runner.js';
import { analyticsEventsMigration } from './analytics-events.js';
import { notificationLogMigration } from './notification-log.js';
import { productActionLogMigration } from './product-action-log.js';
import { userAuditTrailMigration } from './user-audit-trail.js';

/** The sources, per keyspace, in the order they were written. */
export const CQL_MIGRATION_SOURCES: Readonly<
  Partial<Record<CassandraKeyspace, readonly CqlMigrationSource[]>>
> = {
  core: [notificationLogMigration, userAuditTrailMigration, productActionLogMigration],
  /*
   * The second keyspace to gain a table, and the first outside `core`.
   *
   * `analytics_events` ships in P21 because `SRCH-5`'s search analytics have to
   * go somewhere and PDD §5.1 already says where; the module that owns it
   * (`modules/analytics`, `ANA-1`) stays a single `record()` method until P89.
   * It is in `jeiger_analytics` rather than `jeiger_core` because ADR-002 puts
   * it there, and because the credentials that write a metric should not be the
   * credentials that read a notification log.
   */
  analytics: [analyticsEventsMigration],
};

/** The same thing, split into statements — what `CqlMigrationRunner.run` takes. */
export function cqlMigrationsFor(keyspace: CassandraKeyspace): readonly CqlMigrationFile[] {
  return (CQL_MIGRATION_SOURCES[keyspace] ?? []).map(toCqlMigrationFile);
}

/** The keyspaces that have anything to apply, for the migration script's log line. */
export function keyspacesWithCqlMigrations(): readonly CassandraKeyspace[] {
  return Object.entries(CQL_MIGRATION_SOURCES)
    .filter(([, sources]) => (sources?.length ?? 0) > 0)
    .map(([keyspace]) => keyspace as CassandraKeyspace);
}
