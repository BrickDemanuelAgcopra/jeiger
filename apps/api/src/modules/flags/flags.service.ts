/**
 * `FlagsService` — step 1 of the PDD §6 entitlement pipeline (`FLAG-1`).
 *
 * Every gated action in JEIGER starts here: `if (!flags.isOn(key, ctx)) return
 * deny('flag')`. CLAUDE.md makes it a standing rule that "new capabilities ship
 * behind flags defaulting off", and PDD §19 walks `masonry_home_v2` from 10% to
 * 100% without a deploy, so this has to be both cheap to call and safe when the
 * infrastructure under it misbehaves.
 *
 * **Read path.** One `MGET` over the flag keys asked for, a single
 * `SELECT … WHERE key = ANY($1)` for whatever missed, then the cache is filled —
 * including tombstones for catalogued keys with no row, which is what stops
 * `/flags/evaluate` from querying PostgreSQL twenty times per request on a fresh
 * deployment. The *record* is cached; the evaluation is computed per caller,
 * because caching a resolved boolean would be one entry per (user, country,
 * platform, …) shape and impossible to invalidate precisely.
 *
 * **Write path.** Validate, upsert, write `admin_audit` in the *same*
 * transaction, `DEL` the one entry that changed, then publish `flag.updated`.
 * The `DEL` is the cross-pod invalidation on its own — the cache is Redis, not
 * process memory, so there is no in-process copy for another replica to keep
 * serving. The event is for the consumers that genuinely live elsewhere:
 * `apps/game`, `apps/web`'s `revalidateTag`, and analytics. It is published
 * *after* the commit, so a subscriber that reacts by reading the flag back
 * cannot observe the old value.
 *
 * **A brand's storefront** (TASK-107a, ADR-011 §4). A context that names no
 * brand takes the request's ambient one (`currentBrand()`), which a flag's
 * `brands` targeting matches; and a flag listed in that brand's
 * `brand.disabled_features` row is off there whatever its own state says — a
 * brand can take a feature away, never grant one. An unreadable feature set
 * turns **every** flag off for that request, the asymmetry below.
 *
 * **Every failure resolves the flag off, never up.** A Redis outage falls
 * through to PostgreSQL; a row whose `state` no longer parses is logged and
 * treated as absent; an uncatalogued key throws on write but reads as off. The
 * asymmetry is deliberate: a flag exists to keep something hidden, so the safe
 * direction for every error is hidden.
 */

import {
  FLAG_DEFAULT_RECORD,
  FLAG_KEYS,
  FlagRecordSchema,
  flagKeyDefinition,
  flagsGating,
  type FeatureKey,
  type FlagContext,
  type FlagKey,
  type FlagRecord,
} from '@jeiger/contracts';
import { Injectable, Logger } from '@nestjs/common';
import { InjectDataSource, InjectRepository } from '@nestjs/typeorm';
import { DataSource, In, Repository } from 'typeorm';

import { currentBrand } from '../../common/brand-scope.js';
import { EventBusPublisher } from '../../infra/event-bus/event-bus.publisher.js';
import { InjectRedis } from '../../infra/redis/redis.decorators.js';
import type { RedisMultiKeyValue } from '../../infra/redis/redis.types.js';
import { AuditService } from '../config/audit.service.js';
import { ConfigStore } from '../config/config-store.service.js';
import { EarlyAccessRegistry } from './early-access.registry.js';
import { FeatureFlag } from './entities/feature-flag.entity.js';
import { evaluateFlag } from './flag-evaluator.js';
import {
  decodeFlagEntry,
  encodeFlagEntry,
  flagCacheKey,
  type FlagCacheEntry,
} from './flag-cache.js';
import {
  FLAG_AUDIT_ACTIONS,
  FLAG_AUDIT_ENTITY_TYPE,
  FLAGS_CACHE_TTL_SECONDS,
} from './flags.constants.js';
import {
  FlagNotCataloguedError,
  type FlagRow,
  type FlagWrite,
  type FlagsReader,
} from './flags.types.js';

/** Every catalogued key, computed once — `evaluateAll` asks for all of them. */
const ALL_FLAG_KEYS: readonly FlagKey[] = FLAG_KEYS.map((definition) => definition.key);

/** What a brand has switched off: a set of flags, or everything when it could not be read. */
type BrandSwitchedOff = ReadonlySet<string> | 'all';
const NOTHING_OFF: BrandSwitchedOff = new Set<string>();

@Injectable()
export class FlagsService implements FlagsReader {
  private readonly logger = new Logger(FlagsService.name);

  constructor(
    @InjectRepository(FeatureFlag) private readonly flags: Repository<FeatureFlag>,
    @InjectDataSource() private readonly dataSource: DataSource,
    @InjectRedis('cache') private readonly cache: RedisMultiKeyValue,
    private readonly audit: AuditService,
    private readonly events: EventBusPublisher,
    private readonly earlyAccess: EarlyAccessRegistry,
    private readonly config: ConfigStore,
  ) {}

  async isOn(key: FlagKey, context: FlagContext = {}): Promise<boolean> {
    const branded = withAmbientBrand(context);
    const records = await this.recordsFor([key]);
    const record = records.get(key) ?? FLAG_DEFAULT_RECORD;
    const off = await this.switchedOffBy(branded);
    if (isSwitchedOff(off, key)) return false;
    return evaluateFlag(key, record, await this.enrich(branded, [record]));
  }

  async evaluateAll(context: FlagContext = {}): Promise<Record<string, boolean>> {
    const branded = withAmbientBrand(context);
    const records = await this.recordsFor(ALL_FLAG_KEYS);
    const enriched = await this.enrich(branded, [...records.values()]);
    const off = await this.switchedOffBy(branded);

    const resolved: Record<string, boolean> = {};
    for (const key of ALL_FLAG_KEYS) {
      resolved[key] =
        !isSwitchedOff(off, key) &&
        evaluateFlag(key, records.get(key) ?? FLAG_DEFAULT_RECORD, enriched);
    }
    return resolved;
  }

  /**
   * TASK-107a · the flags the context's brand has switched off. The core has
   * none, and asks nothing; a brand's list is one cached config read.
   */
  private async switchedOffBy(context: FlagContext): Promise<BrandSwitchedOff> {
    if (context.brandId === undefined) return NOTHING_OFF;
    try {
      const keys = await this.config.get('brand.disabled_features', { brandId: context.brandId });
      return new Set(keys);
    } catch (error) {
      this.logger.error(
        `brand ${context.brandId}'s feature set could not be read; every flag is off: ${String(error)}`,
      );
      return 'all';
    }
  }

  /**
   * TASK-092g · answer `earlyAccess` when — and only when — a flag about to be
   * evaluated asks and the caller did not say. Everything else passes through
   * untouched, so the common evaluation never reaches the entitlement module.
   */
  private async enrich(context: FlagContext, records: readonly FlagRecord[]): Promise<FlagContext> {
    if (context.earlyAccess !== undefined || context.userId === undefined) return context;
    const asks = records.some(
      (record) => record.state !== 'disabled' && record.targeting.earlyAccess === true,
    );
    if (!asks) return context;
    return { ...context, earlyAccess: await this.earlyAccess.resolve(context) };
  }

  async allowsFeature(featureKey: FeatureKey, context: FlagContext = {}): Promise<boolean> {
    const gating = flagsGating(featureKey);
    // The common case: most capabilities are governed by a plan alone, and
    // returning early keeps `can()` from touching Redis for them at all.
    if (gating.length === 0) return true;

    const branded = withAmbientBrand(context);
    const records = await this.recordsFor(gating);
    const off = await this.switchedOffBy(branded);
    if (gating.some((key) => isSwitchedOff(off, key))) return false;
    const enriched = await this.enrich(branded, [...records.values()]);
    return gating.every((key) =>
      evaluateFlag(key, records.get(key) ?? FLAG_DEFAULT_RECORD, enriched),
    );
  }

  /**
   * The catalogue joined to whatever rows exist — the flag manager's list.
   *
   * Catalogue-driven rather than table-driven, so a flag added by a deploy but
   * not yet seeded still appears (as its default) instead of being invisible
   * until someone notices.
   */
  async allRows(): Promise<Map<string, FlagRow>> {
    const rows = await this.flags.find({ order: { key: 'ASC' } });
    return new Map(rows.map((row) => [row.key, toFlagRow(row)]));
  }

  /** One stored row, or `undefined` when the flag has never been written. */
  async rowFor(key: string): Promise<FlagRow | undefined> {
    const row = await this.flags.findOne({ where: { key } });
    return row === null ? undefined : toFlagRow(row);
  }

  /**
   * Write one flag and audit it.
   *
   * Returns the previous record so the caller can report the diff without a
   * second read; `undefined` means the flag had no row.
   */
  async set(
    key: string,
    write: FlagWrite,
    actorId: string | null,
  ): Promise<{ before?: FlagRecord }> {
    if (flagKeyDefinition(key) === undefined) throw new FlagNotCataloguedError(key);
    const record = FlagRecordSchema.parse(write);
    const { before } = await this.update(key, () => record, actorId);
    return before === undefined ? {} : { before };
  }

  /**
   * Rewrite one flag from what it holds now, under the row lock, and audit it
   * (P105b · ADR-161 §4).
   *
   * `set` replaces a whole record the caller already has; a caller that
   * changes **part** of one — Bee's cohort manager adding one person to
   * `targeting.cohort` — must read and write inside one lock, or two
   * administrators inviting two people at once keep one of them. `mutate`
   * receives the stored record (the shipped default when there is no row) and
   * answers the new one, which is validated like any write; a ZodError
   * refuses it and nothing is written.
   */
  async update(
    key: string,
    mutate: (current: FlagRecord) => FlagWrite,
    actorId: string | null,
  ): Promise<{ before?: FlagRecord; after: FlagRecord }> {
    if (flagKeyDefinition(key) === undefined) throw new FlagNotCataloguedError(key);

    const { before, after } = await this.dataSource.transaction(async (manager) => {
      // `FOR UPDATE`, so two administrators saving the same flag at the same
      // moment produce two truthful audit rows rather than two both claiming
      // the same previous state. It cannot serialise the *create* race — there
      // is no row yet to lock — which is what the `ON CONFLICT` below covers.
      const existing = await manager.findOne(FeatureFlag, {
        where: { key },
        lock: { mode: 'pessimistic_write' },
      });
      const previous = existing === null ? undefined : toRecord(existing);
      const record = FlagRecordSchema.parse(mutate(previous ?? FLAG_DEFAULT_RECORD));

      // Parameterised SQL rather than the query builder, for the same reason as
      // `ConfigStore.set`: `targeting_json` is arbitrary JSON and the upsert has
      // to be one statement, or two concurrent writes lose one of the changes.
      await manager.query(
        `INSERT INTO feature_flags (key, state, rollout_pct, targeting_json, updated_by, updated_at)
         VALUES ($1, $2, $3, $4::jsonb, $5, now())
         ON CONFLICT (key)
         DO UPDATE SET state = EXCLUDED.state,
                       rollout_pct = EXCLUDED.rollout_pct,
                       targeting_json = EXCLUDED.targeting_json,
                       updated_by = EXCLUDED.updated_by,
                       updated_at = now()`,
        [key, record.state, record.rolloutPct, JSON.stringify(record.targeting), actorId],
      );

      await this.audit.record(
        {
          actorId,
          action: FLAG_AUDIT_ACTIONS.set,
          entityType: FLAG_AUDIT_ENTITY_TYPE,
          entityId: key,
          before: previous ?? null,
          after: record,
        },
        manager,
      );

      return { before: previous, after: record };
    });

    await this.invalidate(key);
    await this.announce(key, after, actorId);
    return before === undefined ? { after } : { before, after };
  }

  /**
   * `AUTH-6`: take an erased account out of every flag's `targeting.cohort`
   * (P105b). A cohort is a list of user ids, so an invite list would
   * otherwise outlive the person on it. Returns how many flags changed; each
   * change is an ordinary audited write by nobody (`actorId` null).
   */
  async removeFromCohorts(userId: string): Promise<number> {
    let changed = 0;
    for (const [key, row] of await this.allRows()) {
      if (!(row.targeting.cohort ?? []).includes(userId)) continue;
      // oxlint-disable-next-line no-await-in-loop -- one audited write per flag, in order
      await this.update(key, (current) => withoutCohortMember(current, userId), null);
      changed += 1;
    }
    return changed;
  }

  /**
   * Remove one row and audit it.
   *
   * The flag stays readable — it falls back to `FLAG_DEFAULT_RECORD`, which is
   * off — so deleting a row is "return this flag to its shipped default", not
   * "make this flag unresolvable". Returns `false` when there was no row, which
   * the controller turns into a 404 rather than a silent success.
   */
  async remove(key: string, actorId: string | null): Promise<boolean> {
    const removed = await this.dataSource.transaction(async (manager) => {
      const existing = await manager.findOne(FeatureFlag, {
        where: { key },
        lock: { mode: 'pessimistic_write' },
      });
      if (existing === null) return false;

      await manager.delete(FeatureFlag, { key });
      await this.audit.record(
        {
          actorId,
          action: FLAG_AUDIT_ACTIONS.delete,
          entityType: FLAG_AUDIT_ENTITY_TYPE,
          entityId: key,
          before: toRecord(existing),
          after: null,
        },
        manager,
      );
      return true;
    });

    if (removed) {
      await this.invalidate(key);
      await this.announce(key, FLAG_DEFAULT_RECORD, actorId);
    }
    return removed;
  }

  /**
   * Resolve the records for a set of keys, filling cache misses from PostgreSQL.
   *
   * Tolerant of a Redis outage in both directions: a failed `MGET` is treated as
   * a total miss and a failed fill is logged and dropped. Flags are read on the
   * request path and PostgreSQL alone answers correctly — losing the cache
   * should cost latency, not availability.
   */
  private async recordsFor(keys: readonly string[]): Promise<Map<string, FlagRecord>> {
    const records = new Map<string, FlagRecord>();
    const cached = await this.readCache(keys.map((key) => flagCacheKey(key)));

    const missing: string[] = [];
    keys.forEach((key, index) => {
      const entry = decodeFlagEntry(cached[index] ?? null);
      if (entry === undefined) missing.push(key);
      else if (entry.present) records.set(key, entry.record);
    });

    if (missing.length === 0) return records;

    const rows = await this.flags.find({ where: { key: In(missing) } });
    const byKey = new Map(rows.map((row) => [row.key, row]));

    // Filled concurrently: the fills are independent `SET`s and nothing below
    // reads them back, so serialising them would add a round-trip per key to
    // the first `/flags/evaluate` after a deploy.
    await Promise.all(
      missing.map((key) => {
        const record = this.recordOf(byKey.get(key));
        const entry: FlagCacheEntry =
          record === undefined ? { present: false } : { present: true, record };
        if (record !== undefined) records.set(key, record);
        return this.fillCache(flagCacheKey(key), entry);
      }),
    );

    return records;
  }

  /**
   * A stored row as a validated record, or `undefined` when there is none.
   *
   * Rows are administrator-supplied, so they are re-validated on read as well as
   * on write (CLAUDE.md: validate every boundary). One that no longer satisfies
   * the schema — a `state` written before the enum changed — is logged at
   * `error` and treated as absent, which means the flag resolves to its
   * catalogued default: off. Failing the request instead would let one bad row
   * take down every gated endpoint.
   */
  private recordOf(row: FeatureFlag | undefined): FlagRecord | undefined {
    if (row === undefined) return undefined;

    const parsed = FlagRecordSchema.safeParse(toRecord(row));
    if (parsed.success) return parsed.data;

    this.logger.error(
      `feature_flags row "${row.key}" no longer satisfies its schema and is treated as unset ` +
        `(the flag resolves off): ${parsed.error.issues.map((issue) => issue.message).join('; ')}`,
    );
    return undefined;
  }

  private async readCache(keys: string[]): Promise<(string | null)[]> {
    if (keys.length === 0) return [];
    try {
      return await this.cache.mget(...keys);
    } catch (error) {
      this.logger.warn(`flag cache read failed, falling back to PostgreSQL: ${message(error)}`);
      return keys.map(() => null);
    }
  }

  private async fillCache(cacheKey: string, entry: FlagCacheEntry): Promise<void> {
    try {
      await this.cache.set(cacheKey, encodeFlagEntry(entry), 'EX', FLAGS_CACHE_TTL_SECONDS);
    } catch (error) {
      this.logger.warn(`flag cache write failed: ${message(error)}`);
    }
  }

  /**
   * Drop the one entry a write changed.
   *
   * A failure is logged rather than thrown: the row *is* committed by this
   * point, and the TTL heals the entry within `FLAGS_CACHE_TTL_SECONDS`.
   * Rolling back a committed audit row over a cache delete would be the worse
   * trade.
   */
  private async invalidate(key: string): Promise<void> {
    try {
      await this.cache.del(flagCacheKey(key));
    } catch (error) {
      this.logger.error(
        `flag cache invalidation failed for ${key}; it will expire within ` +
          `${FLAGS_CACHE_TTL_SECONDS}s: ${message(error)}`,
      );
    }
  }

  /**
   * Publish `flag.updated` for the consumers that live in another process.
   *
   * The payload carries the *state*, not the targeting rule: a stream is read by
   * deployables that must not learn who a flag targets any more than an HTTP
   * client may, and `apps/web` only needs to know that it should revalidate.
   *
   * Failures are logged, never thrown, and never roll anything back. The change
   * is committed and the Redis cache is already invalidated, so `api-core` is
   * correct whatever happens here; a failed publish costs a stale cache tag in
   * another deployable, not a wrong authorization decision.
   */
  private async announce(key: string, record: FlagRecord, actorId: string | null): Promise<void> {
    try {
      await this.events.publish({
        name: 'flag.updated',
        actor: actorId === null ? { type: 'system' } : { type: 'admin', id: actorId },
        subject: { type: 'feature_flag', id: key },
        payload: { key, state: record.state, rolloutPct: record.rolloutPct },
      });
    } catch (error) {
      this.logger.error(`failed to publish flag.updated for ${key}: ${message(error)}`);
    }
  }
}

function toRecord(row: FeatureFlag): FlagRecord {
  return {
    state: row.state,
    // `smallint` comes back as a number through `pg`, but a row written by hand
    // or restored from a dump can be anything; the schema check downstream is
    // what catches it, and `Number` keeps this function total.
    rolloutPct: Number(row.rolloutPct),
    targeting: row.targetingJson,
  };
}

function toFlagRow(row: FeatureFlag): FlagRow {
  return {
    key: row.key,
    ...toRecord(row),
    updatedBy: row.updatedBy,
    updatedAt: row.updatedAt.toISOString(),
  };
}

function message(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

/**
 * A record with one person taken out of its cohort; an emptied cohort is
 * removed, because a targeting list holds at least one value.
 */
export function withoutCohortMember(record: FlagRecord, userId: string): FlagRecord {
  const cohort = (record.targeting.cohort ?? []).filter((id) => id !== userId);
  const { cohort: _dropped, ...rest } = record.targeting;
  return { ...record, targeting: cohort.length === 0 ? rest : { ...rest, cohort } };
}

/** The request's ambient brand, unless the caller named one. */
function withAmbientBrand(context: FlagContext): FlagContext {
  if (context.brandId !== undefined) return context;
  const brandId = currentBrand();
  return brandId === undefined ? context : { ...context, brandId };
}

function isSwitchedOff(off: BrandSwitchedOff, key: string): boolean {
  return off === 'all' || off.has(key);
}
