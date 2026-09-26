/**
 * Operational constants for the `entitlement` module.
 *
 * The same line `config.constants.ts` and `flags.constants.ts` draw: everything
 * here is either a detail with no product meaning (a cache key prefix, an audit
 * verb) or something the pipeline needs before it can read anything. A
 * *product* rule — which plan grants what, how many SuperSwipes a week — is an
 * `entitlements` row an administrator writes, and an *operational* rule with a
 * number in it — the cache TTL, the quota cron patterns — is a `config` row
 * (`entitlement.*`, `quota.*` in `CONFIG_KEYS`). Neither is a constant here.
 */

/**
 * PDD §5.1's `entitlement_cache:{userId}`, versioned.
 *
 * Bumping `v1` strands old entries to expire on their own rather than requiring
 * a flush of a Redis instance that also holds sessions and quotas — the same
 * reason `FLAGS_CACHE_PREFIX` carries a version.
 */
export const ENTITLEMENT_CACHE_PREFIX = 'entitlement:v1';

/**
 * PDD §5.1's `like_quota:{userId}` generalised — `quota:v1:{userId}:{key}:{periodStart}`.
 *
 * The period start is *in the key* on purpose: a period rolling over is a key
 * that does not exist yet, so credit expiry is the absence of carry-over rather
 * than a job that has to run on time. See `quota-period.ts`.
 */
export const QUOTA_COUNTER_PREFIX = 'quota:v1';

/**
 * How long a quota counter outlives the period it counts.
 *
 * A day. The counter is meaningless once the period has rolled — nothing reads
 * a past period's key — so this exists only so the nightly reconciliation can
 * still find the final value of a period that ended a few hours earlier. Longer
 * would keep dead keys around; shorter would race the job.
 */
export const QUOTA_COUNTER_GRACE_SECONDS = 86_400;

/**
 * The set of counters that have moved since the last reconciliation.
 *
 * A member is added on the increment that *creates* a period's counter, and
 * popped by the nightly job. It exists so the reconciliation writes only what
 * changed rather than `SCAN`-ning a Redis instance it shares with sessions,
 * queues and four other caches — the work is proportional to usage, not to the
 * keyspace.
 */
export const QUOTA_DIRTY_SET = 'quota:v1:dirty';

/** Audit `action` verbs this module writes. */
export const PLAN_AUDIT_ACTIONS = {
  create: 'plan.create',
  update: 'plan.update',
  setEntitlements: 'plan.entitlements.set',
  subscribe: 'subscription.grant',
  unsubscribe: 'subscription.revoke',
} as const;

/**
 * TASK-092c · the price book's writes, each an `admin_audit` row in the write's
 * own transaction: a price scheduled, ended early or withdrawn before it took
 * effect, and a price test created or moved through its lifecycle.
 */
export const PRICE_BOOK_AUDIT_ACTIONS = {
  schedule: 'plan_price.schedule',
  end: 'plan_price.end',
  withdraw: 'plan_price.withdraw',
  createTest: 'price_test.create',
  testStatus: 'price_test.status',
} as const;
export const PLAN_PRICE_AUDIT_ENTITY_TYPE = 'plan_price';
export const PRICE_TEST_AUDIT_ENTITY_TYPE = 'price_test';

/** Audit `entity_type` for a plan row; the entity id is the plan id. */
export const PLAN_AUDIT_ENTITY_TYPE = 'plan';

/** Audit `entity_type` for a subscription row; the entity id is the subscription id. */
export const SUBSCRIPTION_AUDIT_ENTITY_TYPE = 'user_subscription';
