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
import { conversationTimelineMigration } from './conversation-timeline.js';
import { messagesMigration } from './messages.js';
import { messagesPayloadMigration } from './messages-payload.js';
import { notificationLogMigration } from './notification-log.js';
import { productActionLogMigration } from './product-action-log.js';
import { rpsGameLogMigration } from './rps-game-log.js';
import { swipeActionsMigration } from './swipe-actions.js';
import { userAuditTrailMigration } from './user-audit-trail.js';

/** The sources, per keyspace, in the order they were written. */
export const CQL_MIGRATION_SOURCES: Readonly<
  Partial<Record<CassandraKeyspace, readonly CqlMigrationSource[]>>
> = {
  /*
   * `swipe_actions` (P66) joins `core` rather than `social`: it is engagement
   * history of the `product_action_log` class, and `jeiger_social` exists so
   * that the credentials which write a metric cannot read a private message —
   * an argument that cuts against putting the dating write path there.
   */
  core: [
    notificationLogMigration,
    userAuditTrailMigration,
    productActionLogMigration,
    swipeActionsMigration,
  ],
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
  /*
   * The third keyspace to gain a table, and the one ADR-002 named it for.
   *
   * `jeiger_social` has existed unused since P05. P24 fills it with the two
   * tables PDD §5.1 assigns to Cassandra by name — `messages` and
   * `conversation_timeline` — plus the two index tables their headers argue
   * for. It is a keyspace of its own rather than part of `core` because the
   * credentials that write a notification log should not be the credentials
   * that can read every private message in the platform: ADR-002's whole
   * argument, and nowhere does it apply more directly than here.
   */
  social: [messagesMigration, conversationTimelineMigration, messagesPayloadMigration],
  /*
   * The fourth and last of ADR-002's keyspaces, filled by P58.
   *
   * `jeiger_game` has existed unused since P05 for exactly one table, and PDD
   * §9.2 names it: the commit/reveal log. Its own keyspace for the reason the
   * other three have theirs — the credentials that append a game log should not
   * be the credentials that can read a private message — and with an extra
   * edge here, because `RPS-6` calls this log *immutable* and the smaller the
   * set of roles that can reach it, the more that word is worth.
   */
  game: [rpsGameLogMigration],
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
