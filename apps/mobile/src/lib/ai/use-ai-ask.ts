/**
 * One AI ask, driven by a button (P84f).
 *
 * Every AI surface on the phone has the same three outcomes and the same rule
 * about which is which, so they share the plumbing rather than each screen
 * re-deriving it:
 *
 * - an **answer**, which the caller renders;
 * - a **refusal `can()` has a sentence for** (`aiDenialStep`), which the screen
 *   words itself from its own copy table — never from what the API said, and
 *   never by naming a plan;
 * - anything else, which is the API's own words or the network's.
 *
 * Nothing here runs on mount or on focus. These routes ask a model
 * synchronously and the photo one sends pixels: a read while rendering would
 * bill a vendor for every visit to a screen (PRD §12 q601). `ask()` is only
 * ever a press.
 *
 * A second press replaces the previous answer rather than adding to it, and a
 * slower earlier call cannot overwrite a newer one — the generation counter
 * `useDatingRead` uses, for the same reason.
 */

import { useCallback, useEffect, useRef, useState } from 'react';
import { aiDenialStep, type AiDenialStep } from '@jeiger/contracts';

import { refusalOf } from '../api/refusal';

export interface AiAsk<T> {
  /** What came back, or `undefined` before the first press. */
  readonly answer: T | undefined;
  /** The step to word a refusal by, when PDD §6 gives one a sentence. */
  readonly denied: AiDenialStep | undefined;
  /**
   * What the API (or the network) said, on **every** failure — including one
   * that also produced a `denied` step.
   *
   * Both, rather than one or the other, because the two families want
   * different things: a boolean-gated panel words the step itself and ignores
   * this, while a quota-gated one has no per-step sentence at all and shows
   * whatever came back. Keeping only the step would leave the second family
   * with nothing to print for `quota` and `role`.
   */
  readonly error: string | null;
  readonly pending: boolean;
  readonly ask: () => void;
}

export function useAiAsk<T>(call: () => Promise<T>, fallback: string): AiAsk<T> {
  const [answer, setAnswer] = useState<T | undefined>(undefined);
  const [denied, setDenied] = useState<AiDenialStep | undefined>(undefined);
  const [error, setError] = useState<string | null>(null);
  const [pending, setPending] = useState(false);

  // Read through a ref so an inline arrow in a caller's JSX cannot change the
  // identity of `ask` on every render (P62's rule for the room's callbacks).
  // Assigned in an effect rather than during render: a ref written while
  // rendering is what `react(refs)` forbids, and `ask` is only ever called
  // from a press, which is after the effect has run.
  const latest = useRef(call);
  useEffect(() => {
    latest.current = call;
  }, [call]);
  const generation = useRef(0);

  const ask = useCallback((): void => {
    const mine = ++generation.current;
    setPending(true);
    setDenied(undefined);
    setError(null);

    void (async () => {
      try {
        const next = await latest.current();
        if (mine !== generation.current) return;
        setAnswer(next);
      } catch (caught) {
        if (mine !== generation.current) return;
        const refusal = refusalOf(caught, fallback);
        const step = aiDenialStep(refusal.code);
        // The answer goes with the refusal: a list left on screen under a
        // sentence saying the capability is denied reads as though it were
        // still on offer.
        setAnswer(undefined);
        setError(refusal.message);
        setDenied(step);
      } finally {
        if (mine === generation.current) setPending(false);
      }
    })();
  }, [fallback]);

  return { answer, denied, error, pending, ask };
}
