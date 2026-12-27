'use client';

import { useEffect, useState } from 'react';

/**
 * Counts a resend window down to zero.
 *
 * One interval that clears itself, so a component that unmounts mid-countdown
 * does not leave a timer writing to dead state.
 */
export function useResendCountdown(initial: number): number {
  /*
   * Counted from a **deadline**, not by decrementing a counter.
   *
   * Two reasons. A decrementing counter needs `setSeconds(initial)` when the
   * window changes, which is the cascading `setState`-in-an-effect the lint
   * rule is about; and it drifts, because a tab that is backgrounded stops
   * receiving its interval and resumes from where it left off — showing "12s"
   * a minute after the code actually became resendable.
   */
  /*
   * State is `{ window, remaining }` so a **new** window resets the count
   * during render rather than through an effect.
   *
   * `setRemaining(initial)` inside the effect would be the cascading render
   * React's `set-state-in-effect` rule is about: a second render for a value
   * already known during the first. Comparing the stored window to the incoming
   * one derives the same answer with no extra pass.
   */
  const [counted, setCounted] = useState({ window: initial, remaining: initial });
  const remaining = counted.window === initial ? counted.remaining : initial;

  useEffect(() => {
    if (initial <= 0) return;

    /*
     * The deadline is computed **inside the effect**: `Date.now()` is impure,
     * and reading it during render gives a value that changes on every
     * re-render (React's `purity` rule).
     *
     * Counting to a deadline rather than decrementing also survives a
     * backgrounded tab, which stops receiving intervals and would otherwise
     * resume showing "12s" a minute after the code became resendable.
     */
    const deadline = Date.now() + initial * 1000;

    const timer = setInterval(() => {
      setCounted({
        window: initial,
        remaining: Math.max(0, Math.ceil((deadline - Date.now()) / 1000)),
      });
    }, 1000);

    return () => clearInterval(timer);
  }, [initial]);

  return remaining;
}
