/**
 * `RESTRICTIONS` — "is this account restricted right now?", for the two
 * restrictions PDD §6 cannot answer (`TS-2`).
 *
 * Feature map §31 names three things enforcement can switch off: messaging,
 * event creation and payments. Only one of them is a `FeatureKey`.
 *
 * - **Event creation** is `event.create.meetup` and `event.create.date`, so it
 *   goes through the pipeline as PDD §6 step 3 and the client sees
 *   `deny('mode')`. Nothing needs this port for it.
 * - **Messaging** is not a feature key and should never become one: feature
 *   keys are what a plan sells, and `dm.unlimited` is a *ceiling* on messaging
 *   rather than permission to message at all. A restriction that made messaging
 *   an entitlement would make "your account is restricted" indistinguishable
 *   from "upgrade to message".
 * - **Frozen payments** is not a capability the pipeline resolves either; it is
 *   a condition a charge checks.
 *
 * So those two are asked here, at the point of use, by the module that owns the
 * action — `modules/social` before a send, `modules/commerce` (P26) before a
 * charge. It is the `SOCIAL_GRAPH` shape and it exists for the same reason: a
 * question four modules need to ask, answered without any of them importing the
 * module that knows.
 *
 * ## It fails closed, and that is the opposite of `SOCIAL_GRAPH`
 *
 * A blocked pair leaking through during a database outage costs one unwanted
 * message. A *restriction* leaking through is the platform failing to enforce a
 * decision it made about somebody who was harassing people — which is the
 * failure the restriction exists to prevent. So an implementation that cannot
 * answer must refuse, and the interface says so here rather than leaving each
 * caller to decide.
 */

import type { RestrictionKind } from '@jeiger/contracts';

export const RESTRICTIONS = Symbol('RESTRICTIONS');

export interface RestrictionsPort {
  /**
   * Is this restriction in force for this account?
   *
   * Implementations **fail closed**: a store that cannot be reached answers
   * `true`, logged at `error`. A caller must not catch and continue.
   */
  isRestricted(userId: string, kind: RestrictionKind): Promise<boolean>;

  /**
   * Every restriction in force. For a caller checking more than one, and for
   * a client that wants to explain the refusal rather than only make it.
   *
   * Fails closed the same way: an unanswerable read returns **every** kind.
   */
  liveKinds(userId: string): Promise<readonly RestrictionKind[]>;
}
