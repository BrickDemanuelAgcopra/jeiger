/**
 * The platform event stream (`ANA-1`, PDD §5.1 `analytics_events`).
 *
 * One method. `AnalyticsEventsService.record()` appends a row to the Cassandra
 * table this module owns. Every producer writes through it — the funnel
 * recorders, search, AI, and since P89 the ingestion route — and the only
 * reader is the hourly rollup (`StreamRollupService`).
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
 * ## No IP address, and no account
 *
 * The `user_id` column exists and every row carries `null` in it. P21 left that
 * decision to P89, and P89 kept it (ADR-115 §2): the one per-person figure §34
 * asks for — active accounts — is counted in a HyperLogLog
 * (`ActiveUsersService`), which cannot say whether any one person was active,
 * so no row here is about a person and no `AUTH-6` erasure contributor is
 * needed. Feature map §5's search analytics were already a population question
 * (PRD §12 q67).
 *
 * ## Every row expires (P89)
 *
 * `USING TTL` from `analytics.event_ttl_days`, per write, so an administrator's
 * change applies to new rows. PDD §20: "strict TTLs on logs, roll older
 * analytics into Postgres aggregates" — once the rollups exist the only reader
 * of a raw row is the rollup, and the daily figures it wrote are kept. The
 * value is memoised for a minute because this is on every search's path, and a
 * config read that fails falls back to the catalogued default rather than to no
 * TTL at all: a row that never expires is the one outcome the key exists to
 * prevent (PRD §12 q712).
 */

import { Injectable, Logger } from '@nestjs/common';
import { configKey } from '@jeiger/contracts';

import { CassandraService } from '../../infra/cassandra/cassandra.service.js';
import { ConfigStore } from '../config/config-store.service.js';

const TTL_KEY = 'analytics.event_ttl_days';
const DAY_SECONDS = 86_400;
/** How long one resolved TTL is reused before `ConfigStore` is asked again. */
const TTL_MEMO_MS = 60_000;

/** The catalogued default, for when the config table cannot be read. */
const DEFAULT_TTL_DAYS = configKey(TTL_KEY)?.default as number;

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

  private ttlMemo: { readonly seconds: number; readonly until: number } | undefined;

  constructor(
    private readonly cassandra: CassandraService,
    private readonly config: ConfigStore,
  ) {}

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
      const ttlSeconds = await this.ttlSeconds();
      await this.cassandra.for('analytics').execute(
        `INSERT INTO analytics_events (
           day, hour, event_type, ts, event_id,
           user_id, entity_type, entity_id, region, properties
         ) VALUES (?, ?, ?, ?, now(), ?, ?, ?, ?, ?)
         USING TTL ?`,
        [
          // A `date` and a `tinyint`, both derived from `ts` in UTC. The driver
          // maps a JS `Date` to `date` by its *local* calendar day, so the day
          // is formatted explicitly — otherwise a pod in Sydney and a pod in
          // London would write the same instant into two partitions.
          at.toISOString().slice(0, 10),
          at.getUTCHours(),
          event.type,
          at,
          // See the header: no row here names a person.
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
          ttlSeconds,
        ],
      );
    } catch (error) {
      this.logger.error(
        `could not record ${event.type}: ` +
          (error instanceof Error ? error.message : 'unknown error'),
      );
    }
  }

  /** `analytics.event_ttl_days` in seconds, memoised; the catalogued default when it cannot be read. */
  private async ttlSeconds(): Promise<number> {
    const now = Date.now();
    if (this.ttlMemo !== undefined && now < this.ttlMemo.until) return this.ttlMemo.seconds;
    let days: number;
    try {
      days = await this.config.get(TTL_KEY);
    } catch (error) {
      this.logger.warn(
        `could not read ${TTL_KEY}; using the catalogued ${DEFAULT_TTL_DAYS} days: ` +
          (error instanceof Error ? error.message : 'unknown error'),
      );
      days = DEFAULT_TTL_DAYS;
    }
    this.ttlMemo = { seconds: days * DAY_SECONDS, until: now + TTL_MEMO_MS };
    return this.ttlMemo.seconds;
  }
}
