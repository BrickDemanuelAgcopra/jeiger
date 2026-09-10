/**
 * `analytics_events` — the platform's event stream (PDD §5.1, feature map §34).
 *
 * PDD §5.1 assigns `analytics_events` to Cassandra by name, and `ANA-1`/P89
 * builds the ingestion API, the rollups and the dashboards over it. This
 * migration ships early, in P21, for one reason: `SRCH-5` requires "search
 * analytics", and the P21 prompt names this table as where they go. A search
 * that wrote its own private log would be the second event stream in a system
 * whose design has one.
 *
 * The **table** therefore lands in P21; the module that owns it stays thin
 * until P89. `modules/analytics` exports one method, `AnalyticsEvents.record`,
 * and `modules/search` calls it — because a module that wrote another module's
 * table directly is the thing CLAUDE.md forbids, and the boundary is cheaper to
 * put in now than to retrofit around a second writer.
 *
 * ## The partition key, which is the one thing that cannot be changed later
 *
 * `((day, hour, event_type), ts, event_id)`.
 *
 * Not `((day, event_type))`. This is the highest-volume table JEIGER will have
 * — every search, every impression, every AI call — and one event type's whole
 * day would be a partition that grows without bound on the busiest day of the
 * year, which is the classic way a Cassandra cluster becomes unqueryable. The
 * hour bounds it: a reader wanting a day issues twenty-four partition reads,
 * which is explicit work rather than one query that quietly gets slower for a
 * year. `product_action_log` makes the same trade with `(product_id, day)`.
 *
 * `hour` is the UTC hour of `ts` and is written by the producer rather than
 * derived at read time, because Cassandra cannot compute a partition key.
 *
 * `event_id` is a `timeuuid` from `now()`, generated **server-side**, so two
 * API replicas with drifting clocks still order consistently inside a partition
 * and two events in the same millisecond cannot collide — the rule
 * `user_audit_trail` and `product_action_log` both record, and what keeps the
 * driver's `TimeUuid` inside `infra`.
 *
 * ## What a row carries
 *
 * `event_type` is a dotted name (`search.query`), `entity_type`/`entity_id`
 * name what the event was about when it was about something, `region` is the
 * alpha-2 country the request came from, and `properties` is a
 * `map<text, text>` for the rest. A map rather than columns because this table
 * serves every module: a column per producer's payload would mean a migration
 * per feature, and P89's rollups read the keys they know about.
 *
 * `user_id` is nullable and is the *only* identifier here. **No IP address, in
 * any form**, and no user agent — the `user_audit_trail` and
 * `product_action_log` rule, and it binds hardest here because this table has a
 * row per interaction: anything identifying on it is a movement history rather
 * than a metric. `user_id` is the identifier, and it is the one an `AUTH-6`
 * erasure could remove — which is why P89 owns the erasure contributor for this
 * table and P21 does not write a `user_id` it has no way to erase yet. Search
 * events therefore carry `null`, and the query analytics feature map §5 asks
 * for is a population figure rather than a per-person one. PRD §12 question 67.
 *
 * ## No TTL
 *
 * `default_time_to_live = 0`, as on `notification_log`, `user_audit_trail` and
 * `product_action_log`. The P89 prompt writes "analytics_events (TTL)" without
 * a period, and no design document states one; a number invented here would
 * silently delete history somebody is charting. P89 sets it alongside the
 * retention decision it is making anyway. PRD §12 question 68.
 *
 * A `COMMENT ON` carries no semicolon, deliberately: `splitCqlStatements`
 * treats a semicolon outside a line comment as a terminator.
 */

import type { CqlMigrationSource } from '../../infra/cassandra/cql-migration.runner.js';

export const analyticsEventsMigration: CqlMigrationSource = {
  id: '0001-analytics-events',
  cql: `
    CREATE TABLE IF NOT EXISTS analytics_events (
      day         date,
      hour        tinyint,
      event_type  text,
      ts          timestamp,
      event_id    timeuuid,
      user_id     uuid,
      entity_type text,
      entity_id   uuid,
      region      text,
      properties  map<text, text>,
      PRIMARY KEY ((day, hour, event_type), ts, event_id)
    ) WITH CLUSTERING ORDER BY (ts DESC, event_id ASC)
      AND comment = 'ANA-1 platform event stream. Partitioned by day, UTC hour and event type so no single type can grow an unbounded partition on a busy day. No IP address or user agent in any form. No TTL until P89 states a retention period.';
  `,
};
