/**
 * One read a business screen is drawn from (TASK-311 · `BIZ-14`): asked on every
 * focus, and again after an act.
 *
 * A changed question (another day, another filter) starts from loading and drops
 * the older answer. A failed re-read of the same question keeps what is drawn
 * and says so in `stale`, because a host mid-service must not lose the book.
 */

import { useCallback, useRef, useState } from 'react';
import { useFocusEffect } from 'expo-router';

import { describeError } from '@/lib/api/describe';

export type ReadState<T> =
  | { readonly kind: 'loading' }
  | { readonly kind: 'failed'; readonly message: string }
  | { readonly kind: 'ready'; readonly value: T; readonly stale: string | null };

/** `read` must be stable for one question: wrap it in `useCallback`. */
export function useRead<T>(read: () => Promise<T>): {
  readonly state: ReadState<T>;
  readonly reload: () => Promise<void>;
} {
  const [held, setHeld] = useState<{ of: () => Promise<T>; state: ReadState<T> } | null>(null);
  const asked = useRef(0);

  const reload = useCallback(async (): Promise<void> => {
    asked.current += 1;
    const turn = asked.current;
    try {
      const value = await read();
      if (turn === asked.current) {
        setHeld({ of: read, state: { kind: 'ready', value, stale: null } });
      }
    } catch (caught) {
      if (turn !== asked.current) return;
      const message = describeError(caught);
      setHeld((current) => ({
        of: read,
        state:
          current !== null && current.of === read && current.state.kind === 'ready'
            ? { ...current.state, stale: message }
            : { kind: 'failed', message },
      }));
    }
  }, [read]);

  useFocusEffect(
    useCallback(() => {
      void reload();
    }, [reload]),
  );

  return { state: held !== null && held.of === read ? held.state : { kind: 'loading' }, reload };
}
