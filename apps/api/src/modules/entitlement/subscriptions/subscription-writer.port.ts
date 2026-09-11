/**
 * `SUBSCRIPTION_WRITER` — how `modules/commerce` projects a provider's
 * subscription into `user_subscriptions` without reading or writing that table
 * (`PLAN-3`, P26).
 *
 * The P26 prompt says the Stripe webhooks "update `user_subscriptions` and emit
 * `subscription.changed`". That table belongs to *this* module — CLAUDE.md:
 * "never import another module's repository or read its tables" — so the verb
 * crosses a port and the row stays here. `commerce` decides *what the state
 * is*, because it is the module that talks to Stripe and to the app stores;
 * `entitlement` decides *what that means for a capability*, because it owns the
 * resolver that reads it.
 *
 * The alternative — `commerce` holding a repository for `user_subscriptions` —
 * would put two modules' writes on one table and make "why did this account
 * lose Premium" a question with two possible answers in two codebases.
 *
 * ## Three properties, and each is load-bearing
 *
 * **1. It upserts on `(store, external_id)`, not on `(user, plan)`.** A webhook
 * redelivered twice is the same Stripe subscription and therefore the same row,
 * which is half of "a replayed webhook is a no-op". Keying on the account and
 * the plan instead would make a resubscription after a cancellation collide
 * with the cancelled row.
 *
 * **2. It publishes `subscription.changed` itself, after the commit.** That is
 * what invalidates the entitlement cache in this replica and every other. It is
 * here rather than in `commerce` for the same reason the write is: the event is
 * about a `user_subscriptions` row, and the module that owns the row is the one
 * that can promise the event follows the commit. `PlanService` publishes the
 * identical event for the writes the console makes.
 *
 * **3. A write that changes nothing publishes nothing.** Stripe sends
 * `customer.subscription.updated` for changes that do not touch status or
 * period — a metadata edit, a default payment method — and an event per
 * delivery would drop every subscriber's entitlement cache on a Stripe
 * housekeeping sweep. The writer compares before it publishes.
 */

import type { ProviderSubscriptionState } from '@jeiger/contracts';

export const SUBSCRIPTION_WRITER = Symbol('SUBSCRIPTION_WRITER');

/** What the write did, so a caller can log it and a test can assert on it. */
export interface SubscriptionWriteResult {
  readonly subscriptionId: string;
  /** `created` | `updated` | `unchanged`. `unchanged` publishes no event. */
  readonly outcome: 'created' | 'updated' | 'unchanged';
}

export interface SubscriptionWriterPort {
  /**
   * Write the provider's view of a subscription into `user_subscriptions`.
   *
   * Idempotent on `(store, externalId)`. Publishes `subscription.changed` only
   * when something an entitlement depends on actually moved.
   */
  project(state: ProviderSubscriptionState): Promise<SubscriptionWriteResult>;

  /**
   * End the row for one provider subscription.
   *
   * Separate from `project` with `status: 'cancelled'` because a cancellation
   * arriving as `customer.subscription.deleted` names the subscription and
   * nothing else — there is no plan or renewal date to project, and inventing
   * them to fit one method would be worse than two.
   */
  endByExternalId(
    store: ProviderSubscriptionState['store'],
    externalId: string,
    endsAt: Date,
  ): Promise<SubscriptionWriteResult | null>;
}
