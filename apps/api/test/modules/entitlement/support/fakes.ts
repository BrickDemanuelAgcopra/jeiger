/**
 * Fakes for the six services `EntitlementResolver` orchestrates.
 *
 * They exist for the reason TASK-005's `*.types.ts` ports exist: what the
 * resolver is *for* is the order of six questions, and asserting that order
 * should not need a PostgreSQL, a Redis and a seeded plan catalogue. Each fake
 * below answers one step and records that it was asked, so a test can say both
 * "the earlier reason won" and "the later step was never consulted".
 */

import { configKey, type Decision, type FeatureKey, type ResolvedMatrix } from '@jeiger/contracts';

import type { MatrixResolution } from '../../../../src/modules/entitlement/matrix/entitlement-matrix.service.js';
import type {
  QuotaOutcome,
  QuotaRequest,
} from '../../../../src/modules/entitlement/quota/quota.service.js';

/** Which steps a resolve actually reached. The deny-order tests read this. */
export class StepLog {
  readonly asked: string[] = [];

  record(step: string): void {
    this.asked.push(step);
  }

  reset(): void {
    this.asked.length = 0;
  }
}

/** Step 1 — `FlagsService.allowsFeature`. */
export class FakeFlags {
  on = true;
  throws = false;

  constructor(private readonly log: StepLog) {}

  async allowsFeature(): Promise<boolean> {
    this.log.record('flag');
    if (this.throws) throw new Error('flags are down');
    return this.on;
  }

  /** `business_plan_holder` (ADR-176); off, as it ships. */
  planHolderOn = false;
  /** `organizer_plan_holder` (ADR-177); off, as it ships. */
  organizerPlanHolderOn = false;
  planHolderThrows = false;
  readonly switchesAsked: string[] = [];

  async isOn(key: string): Promise<boolean> {
    this.switchesAsked.push(key);
    if (this.planHolderThrows) throw new Error('flags are down');
    if (key === 'business_plan_holder') return this.planHolderOn;
    return key === 'organizer_plan_holder' && this.organizerPlanHolderOn;
  }
}

/** Step 2 — `GeoEligibilityRegistry.eligible`. */
export class FakeGeo {
  eligibleResult = true;
  throws = false;

  constructor(private readonly log: StepLog) {}

  async eligible(): Promise<{ eligible: boolean; hook?: string }> {
    this.log.record('geo');
    if (this.throws) throw new Error('the rules table is unreachable');
    return { eligible: this.eligibleResult };
  }
}

/** Step 3 — `ModeEligibilityRegistry.eligible`. */
export class FakeModes {
  eligibleResult = true;
  throws = false;

  constructor(private readonly log: StepLog) {}

  async eligible(): Promise<{ eligible: boolean; mode?: string }> {
    this.log.record('mode');
    if (this.throws) throw new Error('the profile store is unreachable');
    return { eligible: this.eligibleResult };
  }
}

/** Step 4 — `EntitlementMatrixService.resolveKey`. */
export class FakeMatrix {
  resolution: MatrixResolution = { granted: true, limit: null, period: null, planIds: ['plan-1'] };
  /** Per-key overrides, for a test that needs two keys to resolve differently. */
  readonly byKey = new Map<FeatureKey, MatrixResolution>();
  matrix: ResolvedMatrix = { planIds: ['plan-1'], grants: {} };
  throws = false;
  invalidated: string[] = [];

  constructor(private readonly log: StepLog) {}

  /** Whose plans step 4 read, in order (ADR-176). */
  readonly resolvedFor: { userId: string; audience: string }[] = [];

  /** TASK-324 · the listing each read named, `undefined` when it named none. */
  readonly listingsAsked: (string | undefined)[] = [];
  invalidatedListings: string[] = [];

  async resolveKey(
    userId: string,
    audience: string,
    key: FeatureKey,
    businessId?: string,
  ): Promise<MatrixResolution> {
    this.log.record('plan');
    this.resolvedFor.push({ userId, audience });
    this.listingsAsked.push(businessId);
    if (this.throws) throw new Error('PostgreSQL is unreachable');
    return this.byKey.get(key) ?? this.resolution;
  }

  async resolve(): Promise<ResolvedMatrix> {
    return this.matrix;
  }

  async invalidate(userId: string): Promise<void> {
    this.invalidated.push(userId);
  }

  async invalidateListing(businessId: string): Promise<void> {
    this.invalidatedListings.push(businessId);
  }
}

/** Step 5 — `RbacService.allows`. Pure and synchronous, like the real one. */
export class FakeRbac {
  allowsResult = true;

  constructor(private readonly log: StepLog) {}

  /** The roles step 5 was handed, in order. */
  readonly rolesAsked: (readonly string[])[] = [];

  allows(roles: readonly string[] = []): boolean {
    this.log.record('role');
    this.rolesAsked.push(roles);
    return this.allowsResult;
  }
}

/** Step 6 — `QuotaService`. */
export class FakeQuotas {
  outcome: QuotaOutcome = {
    allowed: true,
    remaining: 4,
    limit: 5,
    resetsAt: '2026-09-14T00:00:00.000Z',
  };
  throws = false;
  readonly consumed: QuotaRequest[] = [];
  readonly peeked: QuotaRequest[] = [];
  readonly released: QuotaRequest[] = [];

  constructor(private readonly log: StepLog) {}

  async consume(request: QuotaRequest): Promise<QuotaOutcome> {
    this.log.record('quota');
    this.consumed.push(request);
    if (this.throws) throw new Error('the quota counter is unreachable');
    return this.answer(request);
  }

  async peek(request: QuotaRequest): Promise<QuotaOutcome> {
    this.log.record('quota');
    this.peeked.push(request);
    if (this.throws) throw new Error('the quota counter is unreachable');
    return this.answer(request);
  }

  /**
   * An unmetered grant answers unmetered, as the real service does. Without
   * this the fake would report a limit the grant does not have, and the
   * resolver's "only hand back a receipt for something that was counted" would
   * be untestable.
   */
  private answer(request: QuotaRequest): QuotaOutcome {
    if (request.limit === null) {
      return { allowed: true, remaining: null, limit: null, resetsAt: this.outcome.resetsAt };
    }
    return this.outcome;
  }

  async release(request: QuotaRequest): Promise<void> {
    this.released.push(request);
  }
}

/** A `quota`-kind key, so step 6 has something to do. */
export const QUOTA_KEY: FeatureKey = 'dating.superswipe';

/** A `boolean`-kind key, so step 6 is a no-op. */
export const BOOLEAN_KEY: FeatureKey = 'event.create.date';

export function denied(decision: Decision): string | undefined {
  return decision.allowed ? undefined : decision.reason;
}

/**
 * `ConfigStore`, backed by the catalogue's defaults.
 *
 * A real `ConfigStore` would need a repository and a Redis; what the quota
 * tests need is "what does `quota.reset_timezone` resolve to", and the honest
 * answer for an unconfigured platform is the catalogue's default. `overrides`
 * lets a test put a region's value in without a `config` row.
 */
export class FakeConfigStore {
  readonly overrides = new Map<string, unknown>();

  async get<TKey extends string>(key: TKey): Promise<never> {
    if (this.overrides.has(key)) return this.overrides.get(key) as never;

    const definition = configKey(key);
    if (definition === undefined || definition.default === undefined) {
      throw new Error(`FakeConfigStore has no value for "${key}"`);
    }
    return definition.default as never;
  }
}

/**
 * An in-memory Redis wide enough for `QuotaService` — counters and one set.
 *
 * The counter half deliberately stores strings, as Redis does, so a test that
 * reads a value back exercises the same `parseInt` the service does.
 */
export class FakeQuotaRedis {
  readonly counters = new Map<string, number>();
  readonly ttls = new Map<string, number>();
  readonly sets = new Map<string, Set<string>>();
  /** Set to make every command throw, standing in for a Redis outage. */
  failing = false;

  async incr(key: string): Promise<number> {
    this.guard();
    const next = (this.counters.get(key) ?? 0) + 1;
    this.counters.set(key, next);
    return next;
  }

  async decr(key: string): Promise<number> {
    this.guard();
    const next = (this.counters.get(key) ?? 0) - 1;
    this.counters.set(key, next);
    return next;
  }

  async get(key: string): Promise<string | null> {
    this.guard();
    const value = this.counters.get(key);
    return value === undefined ? null : String(value);
  }

  async expire(key: string, seconds: number): Promise<number> {
    this.guard();
    if (!this.counters.has(key)) return 0;
    this.ttls.set(key, seconds);
    return 1;
  }

  async pttl(key: string): Promise<number> {
    this.guard();
    const ttl = this.ttls.get(key);
    return ttl === undefined ? -1 : ttl * 1_000;
  }

  async sadd(key: string, ...members: string[]): Promise<number> {
    this.guard();
    const set = this.sets.get(key) ?? new Set<string>();
    const before = set.size;
    for (const member of members) set.add(member);
    this.sets.set(key, set);
    return set.size - before;
  }

  async spop(key: string, count: number): Promise<string[]> {
    this.guard();
    const set = this.sets.get(key);
    if (set === undefined) return [];
    const taken = [...set].slice(0, count);
    for (const member of taken) set.delete(member);
    return taken;
  }

  async scard(key: string): Promise<number> {
    this.guard();
    return this.sets.get(key)?.size ?? 0;
  }

  private guard(): void {
    if (this.failing) throw new Error('redis is down');
  }
}
