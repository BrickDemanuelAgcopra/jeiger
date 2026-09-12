'use client';

/**
 * `<Gate>` — render a capability's control, an upgrade prompt, or nothing.
 *
 * The component form of `gateOutcome`, so a screen never writes
 * `if (plan === 'premium')` and never writes the three-way branch by hand
 * either. PRD §5.3 is the rule; this is the one place it is implemented for the
 * client.
 *
 * ## The three outcomes, and why `hide` really means nothing
 *
 * | Outcome | Reasons | What renders |
 * | --- | --- | --- |
 * | `allow` | — | `children` |
 * | `upgrade` | `plan`, `quota` | `upgrade`, or nothing if none is given |
 * | `hide` | `flag`, `geo`, `mode`, `role` | **nothing** |
 *
 * A disabled button with no explanation is worse than no button: it advertises
 * an unreleased feature, names a country restriction, or tells somebody what
 * their colleagues can do. The SDK's own header makes this argument and this
 * component is why it is enforceable rather than advisory.
 *
 * `mode` is on the hide side and is the one worth pausing on — Date Mode is
 * something the user *can* turn on, but the control that turns it on lives in
 * settings. A capability that appeared with an "enable Date Mode" prompt on
 * every dating surface would be the same nag twenty times.
 */

import type { Decision, FeatureKey } from '@jeiger/contracts';
import type { ReactNode } from 'react';

import { useCan } from '@/components/can/use-can';

export interface GateProps {
  readonly feature: FeatureKey;
  /** A decision already resolved server-side, so first paint needs no request. */
  readonly initial?: Decision;
  /** Rendered when the capability is allowed. */
  readonly children: ReactNode;
  /** Rendered for `plan` and `quota` — the denials a user can act on. */
  readonly upgrade?: ReactNode;
  /**
   * Rendered while the first answer is in flight.
   *
   * Defaults to nothing rather than a skeleton: a gated control is usually one
   * button among many, and a placeholder that resolves to "hidden" a moment
   * later is a layout shift announcing something that was never there.
   */
  readonly fallback?: ReactNode;
}

export function Gate({
  feature,
  initial,
  children,
  upgrade,
  fallback = null,
}: GateProps): React.JSX.Element | null {
  const { outcome, pending } = useCan(feature, initial);

  if (pending) return <>{fallback}</>;
  if (outcome === 'allow') return <>{children}</>;
  if (outcome === 'upgrade') return <>{upgrade ?? null}</>;
  return null;
}
