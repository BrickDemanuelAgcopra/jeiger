/**
 * Whether an organization's gated form is drawn, worded by the `can()` step
 * that refused it (P101h · `ADS-3`).
 *
 * Lead routing's save is `@Requires('enterprise.routing')` and a data feed's
 * register `@Requires('enterprise.feeds')`. The page asks the same resolver
 * (`GET /me/can`, P87e) and draws the form, or a sentence the viewer can act
 * on: a switch nobody has turned on yet, or a plan that does not include it —
 * never a plan's name. Every other step (`geo`, `mode`, `role`) is not the
 * viewer's to fix and reads as "not available here". The reads beside the form
 * are never gated (P100k): a lapse stops new writes, it hides nothing.
 *
 * Pure, so a unit test holds every deny reason to one of the four.
 */

import type { Decision } from '@jeiger/contracts';

export const CAPABILITY_STEPS = ['open', 'flag', 'plan', 'closed'] as const;
export type CapabilityStep = (typeof CAPABILITY_STEPS)[number];

/**
 * The step a decision lands on. `flagOn` is a second switch the service asks
 * beside the capability (a feed also needs `outbound_webhooks`), read the same
 * way as the capability's own flag.
 */
export function capabilityStepOf(decision: Decision, flagOn = true): CapabilityStep {
  if (!flagOn) return 'flag';
  if (decision.allowed) return 'open';
  if (decision.reason === 'flag') return 'flag';
  if (decision.reason === 'plan' || decision.reason === 'quota') return 'plan';
  return 'closed';
}
