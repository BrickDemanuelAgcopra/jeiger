/**
 * The plan screen's sentences (TASK-094i · `PLAN-1`, `PAY-1` mobile). Which
 * control a card offers is `storePlanControlOf` in contracts; this module only
 * words it, in the web's English (`apps/web/messages/en.json` `plans.*`). No
 * plan name or price is written here: names are the API's and prices the
 * store's (CLAUDE.md: no plan conditionals in client code).
 */

import {
  AdUpgradePromptIdSchema,
  IdSchema,
  type BillingStore,
  type BillingSubscription,
  type StorePlanControl,
} from '@jeiger/contracts';

export const PLANS_COPY = {
  title: 'Plans',
  intro: 'Plans are bought through your app store, at the store’s price.',
  suggested: 'Suggested',
  adPromptNote: 'Plans that include ad-free browsing hide every sponsored slot.',
  loadFailed: 'The plans could not be loaded. Try again in a moment.',
  subscriptionsFailed:
    'Your current plan could not be read, so nothing can be bought right now. Try again in a moment.',
  empty: 'No plans are on offer where you are.',
  currentHeading: 'Your plan',
  unknownPlan: 'A plan no longer on offer',
  none: 'You are not subscribed to a plan.',
  listHeading: 'Plans on offer',
  wallet: 'SuperSwipes, Spotlights and Notes',
  walletHint: 'Your credits and the packs you can buy are in your wallet.',
  restoreHint: 'Bought on another phone, or reinstalled? This finds what the store says you own.',
} as const;

/** How a subscription's status reads beside its plan's name (the web's `plans.status`). */
export const SUBSCRIPTION_STATUS_WORDS: Record<BillingSubscription['status'], string> = {
  trialing: 'on a free trial',
  active: 'active',
  grace: 'payment overdue, still active',
  past_due: 'payment failed',
  cancelled: 'cancelled',
  expired: 'ended',
};

function storeName(store: BillingStore | 'web'): string {
  if (store === 'apple') return 'the App Store';
  if (store === 'google') return 'Google Play';
  return 'the JEIGER website';
}

/**
 * The sentence a card draws when it offers no purchase, or `null` when its
 * control is a button (`subscribe`, `buy`, `sign_in`, `change_in_store`).
 */
export function planControlSentence(
  control: StorePlanControl,
  liveStore: BillingStore | 'web' | undefined,
): string | null {
  switch (control) {
    case 'current':
      return 'Your plan.';
    case 'free':
      return 'Free for everyone.';
    case 'included':
      return 'Included for everyone — end your plan to return to it.';
    case 'held':
      return 'You hold a lifetime plan.';
    case 'managed_on_web':
      return 'Your plan is paid by card on the JEIGER website; change it there.';
    case 'managed_elsewhere':
      return `Your plan is billed by ${storeName(liveStore ?? 'web')}; change it there.`;
    case 'not_in_store':
      return 'Not on sale in the app.';
    case 'change_in_store':
      return 'Your plan is billed by this store. Change plans on its subscriptions page.';
    case 'subscribe':
    case 'buy':
    case 'sign_in':
      return null;
  }
}

/** `?plan=` — a plan id to highlight (a denial's `upgradePath`), or nothing. */
export function highlightedPlanOf(value: string | string[] | undefined): string | undefined {
  const parsed = IdSchema.safeParse(value);
  return parsed.success ? parsed.data : undefined;
}

/**
 * `?promptId=` — an ad serve's upgrade prompt. Read only to say what ad-free
 * means: a store purchase cannot carry it (the store verify takes no prompt),
 * so it is never sent anywhere (PRD §12 q852).
 */
export function adPromptOf(value: string | string[] | undefined): string | undefined {
  const parsed = AdUpgradePromptIdSchema.safeParse(value);
  return parsed.success ? parsed.data : undefined;
}
