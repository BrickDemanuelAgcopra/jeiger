/**
 * The platform event stream (`ANA-1`, PDD §5.1 `analytics_events`).
 *
 * One method. `AnalyticsEventsService.record()` appends a row to the Cassandra
 * table this module owns, and that is the whole of `modules/analytics` until
 * P89 builds the ingestion API, the rollups and the four dashboards on top of
 * it.
 *
 * ## Why it exists in P21 at all
 *
 * `SRCH-5` requires search analytics and PDD §5.1 already says where events go.
 * The alternative was for `modules/search` to write `analytics_events` itself,
 * which is precisely what CLAUDE.md forbids — "never import another module's
 * repository or read its tables" — and the cost of putting the seam in now is
 * this file. The cost of not doing it is a second writer to unpick when P89
 * arrives with the real ingestion path.
 *
 * So this is a **narrow port with one producer today**, not a thin wrapper: the
 * caller hands over a typed event and never sees CQL, a keyspace or a partition
 * key. `hour` and `day` are derived here rather than by the caller, because
 * they are the partition key and a producer that computed them itself could
 * write a row nobody can find.
 *
 * ## Recording never fails the thing it records
 *
 * `record()` returns `void` and swallows everything. A search that returned
 * results and then threw because Cassandra was unreachable would be a far worse
 * outcome than a missing metric — the rule `ActivityTrailService` and
 * `IdentityNotifications` both follow, and the reason callers may fire it
 * without awaiting.
 *
 * ## No IP address, and no user id it cannot erase
 *
 * The `user_id` column exists and P21 writes `null` into it. `AUTH-6` erasure
 * is a registry of contributors, and a module that stored a person's row
 * without registering one is a module whose rows survive an erasure — silently,
 * which is the failure CLAUDE.md names. P89 owns both halves: the contributor
 * and the events that need an account on them. Search analytics do not: feature
 * map §5 asks "what are people searching for", which is a population question.
 * PRD §12 question 67.
 */

import { Injectable, Logger } from '@nestjs/common';

import { CassandraService } from '../../infra/cassandra/cassandra.service.js';

/** One thing that happened, as a producer describes it. */
export interface AnalyticsEvent {
  /** A dotted name: `search.query`, `ai.completion`. Producers own their prefix. */
  readonly type: string;
  /** What it was about, when it was about something. */
  readonly entityType?: string | null;
  readonly entityId?: string | null;
  /** The alpha-2 country the request came from, never one the caller asserted. */
  readonly region?: string | null;
  /**
   * The rest of the payload.
   *
   * `string` values only, because the column is `map<text, text>`: a number
   * silently stringified by the driver would read back as a different type than
   * it was written as, and a rollup comparing `"3"` with `3` is a bug nobody
   * sees until a chart is wrong.
   */
  readonly properties?: Readonly<Record<string, string>>;
  /** Defaults to now. Passed in by tests and by a producer replaying a batch. */
  readonly at?: Date;
}

@Injectable()
export class AnalyticsEventsService {
  private readonly logger = new Logger(AnalyticsEventsService.name);

  constructor(private readonly cassandra: CassandraService) {}

  /**
   * Append one event. Never throws.
   *
   * `now()` produces the `timeuuid` server-side, so two API replicas with
   * drifting clocks still order consistently inside a partition and the
   * driver's `TimeUuid` never leaves `infra` — the rule `user_audit_trail` and
   * `product_action_log` both record.
   */
  async record(event: AnalyticsEvent): Promise<void> {
    const at = event.at ?? new Date();

    try {
      await this.cassandra.for('analytics').execute(
        `INSERT INTO analytics_events (
           day, hour, event_type, ts, event_id,
           user_id, entity_type, entity_id, region, properties
         ) VALUES (?, ?, ?, ?, now(), ?, ?, ?, ?, ?)`,
        [
          // A `date` and a `tinyint`, both derived from `ts` in UTC. The driver
          // maps a JS `Date` to `date` by its *local* calendar day, so the day
          // is formatted explicitly — otherwise a pod in Sydney and a pod in
          // London would write the same instant into two partitions.
          at.toISOString().slice(0, 10),
          at.getUTCHours(),
          event.type,
          at,
          // See the header: null until P89 owns the erasure contributor that
          // would let this table hold an account id honestly.
          null,
          event.entityType ?? null,
          event.entityId ?? null,
          event.region ?? null,
          // A **plain object**, not a `Map`. The driver maps CQL `map` to
          // whichever of the two `clientOptions.encoding.map` names, and the
          // default is the object — so a `Map` is not recognised and is encoded
          // as null, which is a payload silently lost with no error anywhere.
          // Found against a real cluster; `analytics-events.test.ts` pins it.
          event.properties === undefined ? null : { ...event.properties },
        ],
      );
    } catch (error) {
      this.logger.error(
        `could not record ${event.type}: ` +
          (error instanceof Error ? error.message : 'unknown error'),
      );
    }
  }
}
