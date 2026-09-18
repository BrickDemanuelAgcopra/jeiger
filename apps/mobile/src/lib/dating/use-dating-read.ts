/**
 * One screen's read, re-run when it matters (P73).
 *
 * Three triggers, and each is a way the answer goes stale on a phone: the
 * screen **gains focus** (a match made on another screen, a chat that moved
 * the first-move rule), a **dating push** arrives while it is open
 * (`refresh.ts` — a new match, an expiring one), and the screen asks
 * (`reload` after a write). The API is the answer every time; nothing is
 * patched locally from a push.
 *
 * A failed re-read keeps the last good value and reports the error beside it:
 * a matches list that blanks because the network blinked tells somebody their
 * matches are gone.
 */

import { useCallback, useEffect, useRef, useState } from 'react';
import { useFocusEffect } from 'expo-router';

import { describeError } from '../api/describe';
import { onDatingChanged } from './refresh';

export interface DatingRead<T> {
  readonly value: T | undefined;
  readonly error: string | null;
  readonly loading: boolean;
  readonly reload: () => Promise<void>;
}

export function useDatingRead<T>(load: () => Promise<T>): DatingRead<T> {
  const [value, setValue] = useState<T | undefined>(undefined);
  const [error, setError] = useState<string | null>(null);
  const [loading, setLoading] = useState(true);
  const loader = useRef(load);
  useEffect(() => {
    loader.current = load;
  }, [load]);
  const generation = useRef(0);

  const reload = useCallback(async (): Promise<void> => {
    // A slower, older read must not overwrite a newer one.
    const mine = ++generation.current;
    try {
      const next = await loader.current();
      if (mine !== generation.current) return;
      setValue(next);
      setError(null);
    } catch (caught) {
      if (mine === generation.current) setError(describeError(caught));
    } finally {
      if (mine === generation.current) setLoading(false);
    }
  }, []);

  useFocusEffect(
    useCallback(() => {
      void reload();
    }, [reload]),
  );

  useEffect(() => onDatingChanged(() => void reload()), [reload]);

  return { value, error, loading, reload };
}
