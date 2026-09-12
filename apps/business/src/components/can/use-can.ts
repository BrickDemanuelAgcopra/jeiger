'use client';

/**
 * `useCan()` — the hook CLAUDE.md names ("Client gating calls the same `can()`
 * SDK decision (upgrade prompt vs hide)").
 *
 * ## It starts at "hidden", not at "allowed"
 *
 * The first render has no answer yet. Starting optimistic would flash a control
 * the user may not have, and — worse — would let somebody click it before the
 * decision arrives. Starting at `hide` with `pending: true` means a gated
 * control appears when it is known to be allowed and never before. That is the
 * same posture every other step of the pipeline takes: fail in the direction
 * where a capability does not leak.
 *
 * ## A server-rendered answer can be handed in
 *
 * A page that already resolved the key server-side (`lib/server/can.ts`) passes
 * it as `initial`, and the control renders correctly on first paint with no
 * request at all. That is the normal path for anything above the fold; the hook
 * exists for controls that appear later — a menu, a dialog, a card in an
 * infinite list.
 */

/* oxlint-disable react/exhaustive-effect-dependencies -- this rule and
   `react-hooks/exhaustive-deps` disagree about `client`, which comes from
   `useCanClient()`. The compiler-aware rule treats it as stable and calls it an
   *extra* dependency; the classic rule calls the same omission a *missing* one
   and is the stricter, safer position — a context that is replaced (a new
   provider mounting, a test swapping one in) must re-run the effect. Listing it
   is correct, and this is the narrower rule to yield. */

import { useEffect, useState } from 'react';
import { gateOutcome, type Decision, type FeatureKey, type GateOutcome } from '@jeiger/contracts';

import { useCanClient } from '@/components/can/can-provider';

export interface UseCanResult {
  /** What the screen should do: render it, prompt an upgrade, or render nothing. */
  readonly outcome: GateOutcome;
  /** The full decision, for a component that wants the reason. */
  readonly decision: Decision | undefined;
  /** True until the first answer arrives. */
  readonly pending: boolean;
  readonly allowed: boolean;
}

export function useCan(key: FeatureKey, initial?: Decision): UseCanResult {
  const { client } = useCanClient();
  const [decision, setDecision] = useState<Decision | undefined>(initial);
  const [pending, setPending] = useState(initial === undefined);

  /**
   * The key to resolve, or `undefined` when there is nothing to resolve.
   *
   * One derived value rather than a `key` plus a `shouldFetch` boolean, and the
   * difference is not cosmetic: it is the *only* thing the effect depends on,
   * so the dependency list is exactly what the effect reads. Two values — with
   * one of them read solely in an early return — puts
   * `react(exhaustive-effect-dependencies)` and `react-hooks(exhaustive-deps)`
   * in direct conflict, one calling it extra and the other calling it missing.
   *
   * A server-supplied decision is authoritative for this render, so there is
   * nothing to ask: re-asking would spend a request to learn what the page
   * already knows.
   */
  const keyToFetch = initial === undefined ? key : undefined;

  useEffect(() => {
    let cancelled = false;

    /*
     * An async IIFE rather than a `.then().finally()` chain, and **no**
     * `setPending(true)` on entry: the state already starts `true` when there
     * is no `initial`, so setting it again is the cascading render the
     * `set-state-in-effect` rule is about.
     */
    if (keyToFetch === undefined) return;

    void (async () => {
      try {
        const next = await client.can(keyToFetch);
        // The component may have unmounted, or the key may have changed while
        // this was in flight — a stale answer rendered as a current one is the
        // bug this guards.
        if (!cancelled) setDecision(next);
      } finally {
        if (!cancelled) setPending(false);
      }
    })();

    return () => {
      cancelled = true;
    };
  }, [client, keyToFetch]);

  return {
    // `hide` while pending — see the header.
    outcome: decision === undefined ? 'hide' : gateOutcome(decision),
    decision,
    pending,
    allowed: decision?.allowed === true,
  };
}

/**
 * Several keys at once.
 *
 * One round trip whatever the component tree looks like, because the SDK
 * batches within a tick. A dashboard asking about a dozen capabilities is one
 * request, not twelve.
 */
export function useCanAll(
  keys: readonly FeatureKey[],
  initial?: Partial<Record<FeatureKey, Decision>>,
): { readonly outcomes: Partial<Record<FeatureKey, GateOutcome>>; readonly pending: boolean } {
  const { client } = useCanClient();
  const [decisions, setDecisions] = useState<Partial<Record<FeatureKey, Decision>>>(initial ?? {});
  const [pending, setPending] = useState(initial === undefined);

  /*
   * Joined so the effect re-runs when the *contents* change rather than when a
   * caller passes a new array literal with the same keys — which is every
   * render, and would make this a request loop. `undefined` when the page
   * already resolved them, for the reason `useCan`'s `keyToFetch` explains.
   */
  const signature = initial === undefined ? keys.join(',') : undefined;

  useEffect(() => {
    if (signature === undefined) return;

    let cancelled = false;

    void (async () => {
      try {
        const keysForRequest = signature.length === 0 ? [] : (signature.split(',') as FeatureKey[]);
        const next = await client.canAll(keysForRequest);
        if (!cancelled) setDecisions(next);
      } finally {
        if (!cancelled) setPending(false);
      }
    })();

    return () => {
      cancelled = true;
    };
  }, [client, signature]);

  const outcomes: Partial<Record<FeatureKey, GateOutcome>> = {};
  for (const [key, decision] of Object.entries(decisions)) {
    if (decision !== undefined) outcomes[key as FeatureKey] = gateOutcome(decision);
  }

  return { outcomes, pending };
}
