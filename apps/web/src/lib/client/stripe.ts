/**
 * One Stripe.js instance per tab (TASK-094a).
 *
 * `loadStripe` injects Stripe's script and must be called once and outside a
 * render; the promise is memoised per publishable key so every checkout on the
 * page shares it. (The gift, ticket, boost and pay-share checkouts each keep a
 * copy of this that predates it.)
 */

import { loadStripe, type Stripe } from '@stripe/stripe-js';

const instances = new Map<string, Promise<Stripe | null>>();

export function stripeFor(publishableKey: string): Promise<Stripe | null> {
  let instance = instances.get(publishableKey);
  if (instance === undefined) {
    instance = loadStripe(publishableKey);
    instances.set(publishableKey, instance);
  }
  return instance;
}
