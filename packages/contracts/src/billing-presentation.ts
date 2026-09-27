/**
 * What a plan screen and a wallet screen draw, as pure functions (TASK-094i ·
 * `PLAN-1`, `PAY-1`, `PAY-2`; feature map §28, §29).
 *
 * The web wrote these at P94a/P94b (`apps/web/src/lib/{plan-view,wallet-view}.ts`)
 * and the phone now draws the same two screens, so P56's question applies to
 * each: could a second copy **decide differently**? Every function here could —
 * which control a plan card offers (a card offering "Subscribe" beside a live
 * subscription puts a second one on top of it), whether an allowance is "none"
 * or a bare zero that reads as "used up", which order packs are listed in — so
 * they live here, and the web re-exports them under their old names.
 *
 * Nothing here names a plan: every decision reads the plan's own fields
 * (`isDefault`, `interval`, `price`) and the subscription's (`store`,
 * `perpetual`), never a slug (CLAUDE.md: no plan conditionals in client code).
 */

import { liveSubscriptionOf, type PublicPlan } from './plans.js';
import type { BillingStore } from './store-billing.js';
import { CONSUMABLE_KINDS, type ConsumableKind, type WalletAllowance } from './wallet.js';

/** The fields of a subscription a plan screen reads (`BillingSubscription` has them all). */
export interface PlanScreenSubscription {
  readonly id: string;
  readonly planId: string;
  readonly status: string;
  readonly store: BillingStore | 'web';
  readonly perpetual: boolean;
  readonly cancelAtPeriodEnd: boolean;
}

/**
 * The control one plan card offers on the **web**, where plans are paid by card.
 *
 * - `current` — the viewer's live plan; the card says so and nothing else. A
 *   signed-in account with no subscription holds the free tier.
 * - `free` — the free tier, shown to a visitor who is not signed in: it is
 *   nobody's plan yet.
 * - `included` — the audience's free tier, held without a subscription; there
 *   is nothing to buy (cancelling a paid plan is how somebody returns to it).
 * - `subscribe` / `change` — start a subscription, or move the live one.
 * - `buy` — a lifetime plan, bought once (`POST /me/lifetime-purchases`).
 * - `managed_elsewhere` — the live subscription is billed by a store, which is
 *   where it is changed (P78).
 * - `held` — the viewer holds a lifetime plan; it is never changed or renewed.
 * - `unavailable` — a paid plan with no price here; nothing can be charged.
 */
export type PlanControl =
  | 'current'
  | 'free'
  | 'included'
  | 'subscribe'
  | 'change'
  | 'buy'
  | 'managed_elsewhere'
  | 'held'
  | 'unavailable';

export function planControlOf(
  plan: PublicPlan,
  live: PlanScreenSubscription | undefined,
  signedIn: boolean,
): PlanControl {
  if (live !== undefined && live.planId === plan.id) return 'current';
  if (plan.isDefault) {
    if (!signedIn) return 'free';
    return live === undefined ? 'current' : 'included';
  }
  if (plan.price === null) return 'unavailable';
  if (live !== undefined && live.store !== 'web') return 'managed_elsewhere';
  if (live !== undefined && live.perpetual) return 'held';
  if (plan.interval === 'lifetime') return 'buy';
  return live === undefined ? 'subscribe' : 'change';
}

/**
 * The live subscription a plan screen acts on, and whether it has recurring
 * controls (cancel) **on the web**: a store subscription is cancelled at the
 * store and a lifetime one is never cancelled at all.
 */
export function planScreenLiveOf<T extends PlanScreenSubscription>(
  subscriptions: readonly T[],
): { readonly live: T | undefined; readonly cancellable: boolean } {
  const live = liveSubscriptionOf(subscriptions);
  return {
    live,
    cancellable:
      live !== undefined && live.store === 'web' && !live.perpetual && !live.cancelAtPeriodEnd,
  };
}

/**
 * The control one plan card offers **in the phone app**, where plans are sold
 * by the App Store and Google Play (P78, ADR-086) — so the question is not
 * "is there a card price here" but "does this device's store sell it".
 *
 * - `current`, `free`, `included`, `held` — as on the web.
 * - `subscribe` / `buy` — this store sells the plan and nothing is live: a
 *   subscription, or a lifetime plan bought once (a non-consumable).
 * - `change_in_store` — a subscription this same store bills is live. Buying a
 *   second product here would, on Play, start a **second** subscription beside
 *   it (a plan change needs the store's own replacement flow), so the card
 *   sends the person to the store's subscription page instead.
 * - `managed_on_web` — the live subscription is paid by card on the website,
 *   which is the only place it can be changed or cancelled; a store purchase
 *   here would bill twice.
 * - `managed_elsewhere` — the other store bills the live subscription.
 * - `not_in_store` — this store does not sell the plan (not mapped to a
 *   product, not approved, or not in this storefront). Nothing about another
 *   way to pay is said: store rules forbid steering a buyer out of the app.
 * - `sign_in` — a visitor, shown any paid plan: a purchase is bound to an
 *   account, and so is the store session that says what the store sells, so
 *   whether it is on sale here is only known once somebody signs in.
 */
export type StorePlanControl =
  | 'current'
  | 'free'
  | 'included'
  | 'held'
  | 'subscribe'
  | 'buy'
  | 'change_in_store'
  | 'managed_on_web'
  | 'managed_elsewhere'
  | 'not_in_store'
  | 'sign_in';

export function storePlanControlOf(input: {
  readonly plan: PublicPlan;
  readonly live: PlanScreenSubscription | undefined;
  readonly signedIn: boolean;
  /** Whether this device's store returned a product for the plan. */
  readonly soldHere: boolean;
  /** The store this device buys from; `null` where there is none. */
  readonly deviceStore: BillingStore | null;
}): StorePlanControl {
  const { plan, live, signedIn, soldHere, deviceStore } = input;
  if (live !== undefined && live.planId === plan.id) return 'current';
  if (plan.isDefault) {
    if (!signedIn) return 'free';
    return live === undefined ? 'current' : 'included';
  }
  if (live !== undefined) {
    if (live.perpetual) return 'held';
    if (live.store === 'web') return 'managed_on_web';
    return live.store === deviceStore ? 'change_in_store' : 'managed_elsewhere';
  }
  // Before the store question: the store session belongs to an account, so a
  // visitor's phone has no catalogue to ask, and "not on sale" would be wrong.
  if (!signedIn) return 'sign_in';
  if (!soldHere) return 'not_in_store';
  return plan.interval === 'lifetime' ? 'buy' : 'subscribe';
}

/**
 * How a kind's weekly allowance is said. Under an unlimited grant nothing is
 * counted, and a kind the plan grants nothing of is `none` — a bare `0` would
 * read as "used up".
 */
export type WalletAllowanceSummary =
  | { readonly kind: 'unlimited' }
  | { readonly kind: 'none' }
  | { readonly kind: 'weekly'; readonly count: number; readonly resetsAt: string | null };

export function walletAllowanceSummary(allowance: WalletAllowance): WalletAllowanceSummary {
  if (!allowance.granted || allowance.limit === null) {
    return allowance.unlimited ? { kind: 'unlimited' } : { kind: 'none' };
  }
  return { kind: 'weekly', count: allowance.limit, resetsAt: allowance.resetsAt };
}

/**
 * Packs grouped under the kind they add to, in catalogue order, smallest pack
 * first (ties by id); a kind with none is left out. Generic over the pack's
 * shape because the web lists the API's priced SKUs and the phone the store's
 * products — the order must be the same one.
 */
export function consumablePacksByKind<
  T extends { readonly kind: ConsumableKind; readonly quantity: number },
>(
  packs: readonly T[],
  idOf: (pack: T) => string,
): { readonly kind: ConsumableKind; readonly packs: readonly T[] }[] {
  return CONSUMABLE_KINDS.map((kind) => {
    // `.sort()` on the array `.filter()` just made, not `.toSorted()`: the phone
    // calls this and Hermes has none of the ES2023 change-by-copy methods.
    const ofKind = packs.filter((pack) => pack.kind === kind);
    ofKind.sort((a, b) => a.quantity - b.quantity || idOf(a).localeCompare(idOf(b)));
    return { kind, packs: ofKind };
  }).filter((group) => group.packs.length > 0);
}
