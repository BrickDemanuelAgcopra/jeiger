/**
 * `EntitlementMatrixService` — step 4 of the PDD §6 pipeline (`PLAN-2`).
 *
 * ```ts
 * const ent = await entitlements.resolve(ctx.userId, key);   // ← here
 * if (!ent.granted) return deny('plan', ent.upgradePath);
 * ```
 *
 * **What a resolve is.** PDD §5.3: "effective entitlements = union of active
 * plans + add-ons". So: the plans this account holds through an entitling
 * `user_subscriptions` row, plus its audience's default plan (the Free tier
 * every account holds without a row), merged cell by cell through
 * `mergeEntitlementValues` — OR for booleans, max for numbers, unlimited wins.
 * An add-on is a plan the account holds like any other, which is why there is
 * no second code path for it.
 *
 * **`ends_at` overrides `status`.** A row is entitling when its status says so
 * *and* its `ends_at` has not passed. A lifecycle job that fails to run must not
 * leave a cancelled subscription granting a capability indefinitely, and the
 * job that would have flipped the status belongs to P26.
 *
 * **The cache holds the matrix, not a decision** (`entitlement-cache.ts`), keyed
 * by user, with a TTL of `entitlement.cache_ttl_seconds` — 60, and capped at 60
 * by the key's own schema. `subscription.changed` deletes the entry, and that
 * `DEL` is the cross-pod invalidation on its own: the cache is Redis, so there
 * is no in-process copy for another replica to keep serving. The TTL exists to
 * bound how wrong the cache can be when that message is *lost*, which is the
 * only failure it protects against.
 *
 * **A Redis outage costs latency, not correctness.** A failed read falls
 * through to PostgreSQL and a failed write is logged and dropped, exactly as
 * `FlagsService` does. This is the one step of the pipeline where failing open
 * on the *cache* is right: PostgreSQL alone answers correctly, so there is
 * nothing to protect by refusing.
 *
 * A failure to read PostgreSQL is different and is not caught here — it
 * propagates, and `EntitlementResolver` turns it into a denial. A plan grant is
 * a thing somebody paid for, and the safe direction when the platform cannot
 * tell whether they did is to refuse rather than to hand it out.
 */

import {
  ResolvedMatrixSchema,
  entitlementValueSchemaFor,
  isFeatureKey,
  mergeEntitlementValues,
  type EntitlementValue,
  type FeatureAudience,
  type FeatureKey,
  type ResolvedEntitlement,
  type ResolvedMatrix,
} from '@jeiger/contracts';
import { Injectable, Logger } from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { In, Repository } from 'typeorm';

import { InjectRedis } from '../../../infra/redis/redis.decorators.js';
import type { RedisMultiKeyValue } from '../../../infra/redis/redis.types.js';
import { ConfigStore } from '../../config/config-store.service.js';
import { PlanEntitlementRow } from '../entities/plan-entitlement.entity.js';
import { Plan } from '../entities/plan.entity.js';
import { UserSubscriptionRow } from '../entities/user-subscription.entity.js';
import {
  decodeListingEntry,
  decodeMatrixEntry,
  encodeListingEntry,
  encodeMatrixEntry,
  entitlementCacheKey,
  listingBasisOf,
  listingEntitlementCacheKey,
} from './entitlement-cache.js';
import { chooseUpgradePath, type UpgradeCandidate } from './upgrade-path.js';

/** One row of the upgrade-path query. */
interface UpgradeRow {
  readonly id: string;
  readonly slug: string;
  readonly upgrade_path: string | null;
  /** `->>` yields text, so this is a string or null even though it holds a number. */
  readonly price_amount: string | null;
  readonly value_json: unknown;
}

/** An empty matrix — an account with no plans, which is every organizer today. */
const NO_PLANS: ResolvedMatrix = Object.freeze({ planIds: [], grants: {} });

/** What step 4 hands to steps 5 and 6. */
export interface MatrixResolution extends ResolvedEntitlement {
  /** The plan to offer when `granted` is false. Absent when nothing grants the key. */
  readonly upgradePath?: string;
}

@Injectable()
export class EntitlementMatrixService {
  private readonly logger = new Logger(EntitlementMatrixService.name);

  constructor(
    @InjectRepository(Plan) private readonly plans: Repository<Plan>,
    @InjectRepository(PlanEntitlementRow)
    private readonly cells: Repository<PlanEntitlementRow>,
    @InjectRepository(UserSubscriptionRow)
    private readonly subscriptions: Repository<UserSubscriptionRow>,
    @InjectRedis('cache') private readonly cache: RedisMultiKeyValue,
    private readonly config: ConfigStore,
  ) {}

  /**
   * Every capability this account holds, resolved and cached.
   *
   * `audience` decides which default plan applies and is the account's
   * `userType`, which the principal already carries — so this needs no read of
   * `users`.
   *
   * TASK-324 · with a `businessId` it is what **that listing** may do: the
   * account's plans plus the add-ons bought for the listing, whoever paid for
   * them. Without one, an add-on bought for a listing is not read at all.
   */
  async resolve(
    userId: string,
    audience: FeatureAudience,
    businessId?: string,
  ): Promise<ResolvedMatrix> {
    if (businessId !== undefined) return this.resolveForListing(userId, audience, businessId);

    const cacheKey = entitlementCacheKey(userId);

    const cached = decodeMatrixEntry(await this.readCache(cacheKey), audience);
    if (cached !== undefined) return cached;

    const matrix = await this.readMatrix(userId, audience);
    await this.fillCache(cacheKey, audience, matrix);
    return matrix;
  }

  /**
   * The account's matrix merged with one listing's add-ons.
   *
   * One round trip reads both entries. The listing's entry is used only when
   * it was built on the account matrix read beside it (`listingBasisOf`), so a
   * change to the owner's plans — which drops the owner's entry — can never be
   * answered from a listing entry merged with the old ones.
   */
  private async resolveForListing(
    userId: string,
    audience: FeatureAudience,
    businessId: string,
  ): Promise<ResolvedMatrix> {
    const accountKey = entitlementCacheKey(userId);
    const listingKey = listingEntitlementCacheKey(businessId);
    const [accountRaw, listingRaw] = await this.readCachePair(accountKey, listingKey);

    let account = decodeMatrixEntry(accountRaw, audience);
    if (account === undefined) {
      account = await this.readMatrix(userId, audience);
      await this.fillCache(accountKey, audience, account);
    }

    const basis = listingBasisOf(userId, account);
    const cached = decodeListingEntry(listingRaw, audience, basis);
    if (cached !== undefined) return cached;

    const addOns = await this.listingPlanIds(businessId);
    const merged = addOns.every((id) => account.planIds.includes(id))
      ? account
      : await this.matrixOf([...new Set([...account.planIds, ...addOns])].toSorted());
    try {
      const ttl = await this.config.get('entitlement.cache_ttl_seconds');
      await this.cache.set(listingKey, encodeListingEntry(audience, basis, merged), 'EX', ttl);
    } catch (error) {
      this.logger.warn(`entitlement cache write failed: ${message(error)}`);
    }
    return merged;
  }

  /** The entitling add-ons bought for one listing. PostgreSQL's clock, as `activePlanIds`. */
  private async listingPlanIds(businessId: string): Promise<string[]> {
    const rows = await this.subscriptions.manager.query<{ plan_id: string }[]>(
      `SELECT DISTINCT plan_id
         FROM user_subscriptions
        WHERE business_id = $1
          AND status IN ('trialing', 'active', 'grace')
          AND (ends_at IS NULL OR ends_at > now())`,
      [businessId],
    );
    return rows.map((row) => row.plan_id);
  }

  /**
   * One capability, with the upgrade path worked out when it is not granted.
   *
   * The upgrade-path query runs only on a *denial*, which is the shape that
   * matters: an allowed request — the common one — costs one cache read and
   * nothing else.
   */
  async resolveKey(
    userId: string,
    audience: FeatureAudience,
    featureKey: FeatureKey,
    businessId?: string,
  ): Promise<MatrixResolution> {
    const matrix = await this.resolve(userId, audience, businessId);
    const grant = matrix.grants[featureKey];

    if (grant !== undefined && grant.granted) return grant;

    const upgradePath = await this.upgradePathFor(audience, featureKey, matrix.planIds);
    const denied: ResolvedEntitlement = grant ?? {
      granted: false,
      limit: null,
      period: null,
      planIds: [],
    };
    return upgradePath === undefined ? denied : { ...denied, upgradePath };
  }

  /**
   * The plan to offer for a capability this audience's plans can grant.
   *
   * Not cached: it is only computed on a denial, and caching it would mean an
   * administrator ticking a box in the plan builder did not change what the
   * upgrade prompt offers until an entry expired.
   */
  async upgradePathFor(
    audience: FeatureAudience,
    featureKey: FeatureKey,
    heldPlanIds: readonly string[] = [],
  ): Promise<string | undefined> {
    /*
     * Parameterised SQL rather than the query builder, for the reason
     * `FlagsService.set` gives: the shape wanted here is a left join plus a
     * `jsonb` field extraction, and expressing that through property paths
     * produces something less readable than the statement it compiles to.
     */
    const rows = await this.plans.manager.query<UpgradeRow[]>(
      `SELECT p.id,
              p.slug,
              p.upgrade_path,
              (p.price_json ->> 'amount') AS price_amount,
              e.value_json
         FROM plans p
         LEFT JOIN entitlements e ON e.plan_id = p.id AND e.feature_key = $2
        WHERE p.audience = $1 AND p.status = 'active'`,
      [audience, featureKey],
    );

    const byId = new Map<string, UpgradeCandidate>();
    const granting: UpgradeCandidate[] = [];

    for (const row of rows) {
      const candidate: UpgradeCandidate = {
        id: row.id,
        slug: row.slug,
        priceAmount: row.price_amount === null ? null : Number(row.price_amount),
        upgradePath: row.upgrade_path,
      };
      byId.set(row.id, candidate);

      // A plan with no cell for this key is the ordinary case — the left join
      // produced a null — and is not a schema violation, so it is skipped
      // before `cellValue` gets a chance to log one.
      if (row.value_json == null) continue;
      const value = this.cellValue(featureKey, row.value_json);
      if (value !== undefined && grants(value)) granting.push(candidate);
    }

    return chooseUpgradePath(heldPlanIds, granting, byId);
  }

  /**
   * TASK-092g · whether `planId`'s own cell grants `featureKey` — not an
   * account's union, one plan. A missing or schema-invalid cell grants nothing.
   */
  async planGrants(planId: string, featureKey: FeatureKey): Promise<boolean> {
    const cell = await this.cells.findOne({ where: { planId, featureKey } });
    if (cell === null) return false;
    const value = this.cellValue(featureKey, cell.valueJson);
    return value !== undefined && grants(value);
  }

  /** Drop one account's entry. Called by the `subscription.changed` listener. */
  async invalidate(userId: string): Promise<void> {
    try {
      await this.cache.del(entitlementCacheKey(userId));
    } catch (error) {
      // Logged rather than thrown: the subscription row *is* committed by this
      // point, and the TTL heals the entry within a minute. Rolling back a
      // committed payment over a cache delete would be the worse trade.
      this.logger.error(
        `entitlement cache invalidation failed for ${userId}; it will expire within the ` +
          `configured TTL: ${message(error)}`,
      );
    }
  }

  /**
   * TASK-324 · drop one listing's entry, when an add-on bought for it changed.
   * Logged, never thrown, for `invalidate`'s reason.
   */
  async invalidateListing(businessId: string): Promise<void> {
    try {
      await this.cache.del(listingEntitlementCacheKey(businessId));
    } catch (error) {
      this.logger.error(
        `entitlement cache invalidation failed for listing ${businessId}; it will expire within ` +
          `the configured TTL: ${message(error)}`,
      );
    }
  }

  /**
   * Read the matrix from PostgreSQL.
   *
   * Two queries rather than one join: the plan set is small (a default plan and
   * usually zero or one subscriptions) and the second query is keyed by it, so
   * a join would fan the cells out across the subscription rows and then need
   * de-duplicating in memory anyway.
   */
  private async readMatrix(userId: string, audience: FeatureAudience): Promise<ResolvedMatrix> {
    return this.matrixOf(await this.activePlanIds(userId, audience));
  }

  /** The merged grants of a set of plans. */
  private async matrixOf(planIds: readonly string[]): Promise<ResolvedMatrix> {
    if (planIds.length === 0) return NO_PLANS;

    const cells = await this.cells.find({ where: { planId: In([...planIds]) } });

    const resolved: Record<string, ResolvedEntitlement> = {};
    const merged = new Map<FeatureKey, { value: EntitlementValue; planIds: string[] }>();

    for (const cell of cells) {
      if (!isFeatureKey(cell.featureKey)) continue;
      const value = this.cellValue(cell.featureKey, cell.valueJson);
      if (value === undefined) continue;

      const existing = merged.get(cell.featureKey);
      if (existing === undefined) {
        merged.set(cell.featureKey, { value, planIds: [cell.planId] });
      } else {
        existing.value = mergeEntitlementValues(existing.value, value);
        existing.planIds.push(cell.planId);
      }
    }

    for (const [featureKey, entry] of merged) {
      resolved[featureKey] = toResolved(entry.value, entry.planIds);
    }

    // Parsed rather than cast: the object was assembled from database rows, and
    // the same schema that guards the cache should guard the thing being put
    // into it.
    return ResolvedMatrixSchema.parse({ planIds, grants: resolved });
  }

  /**
   * The plans this account holds: its entitling subscriptions plus the audience
   * default.
   *
   * The default is included even when the account has a paid plan, because the
   * union is a union — a Free tier grant the paid tier happens not to restate
   * must not disappear when somebody upgrades.
   */
  private async activePlanIds(userId: string, audience: FeatureAudience): Promise<string[]> {
    const [subscribed, fallback] = await Promise.all([
      // `ends_at > now()` is evaluated by PostgreSQL rather than against a
      // JavaScript clock, so two replicas whose system time has drifted still
      // agree about whether a subscription has lapsed.
      this.subscriptions.manager.query<{ plan_id: string }[]>(
        `SELECT DISTINCT plan_id
           FROM user_subscriptions
          WHERE user_id = $1
            -- TASK-324: an add-on bought for one listing is that listing's alone.
            AND business_id IS NULL
            AND status IN ('trialing', 'active', 'grace')
            AND (ends_at IS NULL OR ends_at > now())`,
        [userId],
      ),
      this.plans.findOne({
        where: { audience, isDefault: true, status: 'active' },
        select: { id: true },
      }),
    ]);

    const ids = new Set(subscribed.map((row) => row.plan_id));
    if (fallback !== null) ids.add(fallback.id);
    // Sorted so a cache entry for one account is byte-identical between reads,
    // which makes a diff in the logs mean something.
    return [...ids].toSorted();
  }

  /**
   * One `value_json`, validated against the shape its feature key requires.
   *
   * A row that no longer satisfies its schema — a `boolean` key that became a
   * `quota` key in a later catalogue — is logged at `error` and **skipped**, so
   * the capability falls back to "not granted by this plan". Failing the
   * request instead would let one bad cell take down every gated endpoint;
   * treating it as granted would hand out a capability nobody configured.
   */
  private cellValue(featureKey: FeatureKey, raw: unknown): EntitlementValue | undefined {
    const parsed = entitlementValueSchemaFor(featureKey).safeParse(raw);
    if (parsed.success) return parsed.data;

    this.logger.error(
      `entitlements row for "${featureKey}" no longer satisfies its schema and is ignored ` +
        `(the capability is not granted by that plan): ` +
        parsed.error.issues.map((issue) => issue.message).join('; '),
    );
    return undefined;
  }

  private async readCache(cacheKey: string): Promise<string | null> {
    try {
      const [raw = null] = await this.cache.mget(cacheKey);
      return raw;
    } catch (error) {
      this.logger.warn(
        `entitlement cache read failed, falling back to PostgreSQL: ${message(error)}`,
      );
      return null;
    }
  }

  /** Two entries in one round trip; a failed read is two misses. */
  private async readCachePair(
    first: string,
    second: string,
  ): Promise<[string | null, string | null]> {
    try {
      const [a = null, b = null] = await this.cache.mget(first, second);
      return [a, b];
    } catch (error) {
      this.logger.warn(
        `entitlement cache read failed, falling back to PostgreSQL: ${message(error)}`,
      );
      return [null, null];
    }
  }

  private async fillCache(
    cacheKey: string,
    audience: FeatureAudience,
    matrix: ResolvedMatrix,
  ): Promise<void> {
    try {
      const ttl = await this.config.get('entitlement.cache_ttl_seconds');
      await this.cache.set(cacheKey, encodeMatrixEntry(audience, matrix), 'EX', ttl);
    } catch (error) {
      this.logger.warn(`entitlement cache write failed: ${message(error)}`);
    }
  }
}

/** Whether a merged value grants anything at all. A zero allowance grants nothing. */
function grants(value: EntitlementValue): boolean {
  if (typeof value === 'boolean') return value;
  return value.limit === null || value.limit > 0;
}

/** A merged cell, in the shape steps 5 and 6 read. */
function toResolved(value: EntitlementValue, planIds: string[]): ResolvedEntitlement {
  if (typeof value === 'boolean') {
    return { granted: value, limit: null, period: null, planIds };
  }
  return {
    granted: grants(value),
    limit: value.limit,
    period: 'period' in value ? value.period : null,
    planIds,
  };
}

function message(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}
