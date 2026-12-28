/**
 * Which business a screen is for, and whether the phone may show it
 * (TASK-310 · `BIZ-14`).
 *
 * `web` is the flag `mobile_business` off, or a listing this account does not
 * work at: the screen hands the same path to the dashboard, which decides for
 * itself. Read on every focus, because a role can be taken away between two
 * visits, and the API asks again on each request whatever this says.
 */

import { useCallback, useState } from 'react';
import { useFocusEffect } from 'expo-router';
import type { MyBusiness } from '@jeiger/contracts';

import { myBusinesses } from '@/lib/api/business-desk';
import { ApiError } from '@/lib/api/client';
import { describeError } from '@/lib/api/describe';
import { myFlagsOf } from '@/lib/api/flags';

export type Businesses =
  | { readonly kind: 'loading' }
  | { readonly kind: 'signedOut' }
  | { readonly kind: 'failed'; readonly message: string }
  | { readonly kind: 'web' }
  | { readonly kind: 'ready'; readonly items: readonly MyBusiness[] };

export type BusinessGate =
  | Exclude<Businesses, { kind: 'ready' }>
  | { readonly kind: 'ready'; readonly business: MyBusiness; readonly count: number };

export function useMyBusinesses(): { state: Businesses; retry: () => void } {
  const [state, setState] = useState<Businesses>({ kind: 'loading' });

  const read = useCallback(async (): Promise<void> => {
    try {
      const [items, flags] = await Promise.all([myBusinesses(), myFlagsOf(['mobile_business'])]);
      setState(flags.mobile_business ? { kind: 'ready', items } : { kind: 'web' });
    } catch (caught) {
      if (caught instanceof ApiError && caught.isUnauthorized) {
        setState({ kind: 'signedOut' });
        return;
      }
      const message = describeError(caught);
      // A failed re-read on focus keeps what is drawn, and the draft typed there.
      setState((current) => (current.kind === 'ready' ? current : { kind: 'failed', message }));
    }
  }, []);

  useFocusEffect(
    useCallback(() => {
      void read();
    }, [read]),
  );

  const retry = useCallback(() => {
    setState({ kind: 'loading' });
    void read();
  }, [read]);

  return { state, retry };
}

export function useBusiness(businessId: string): { gate: BusinessGate; retry: () => void } {
  const { state, retry } = useMyBusinesses();
  if (state.kind !== 'ready') return { gate: state, retry };
  const business = state.items.find((item) => item.id === businessId);
  return {
    gate:
      business === undefined
        ? { kind: 'web' }
        : { kind: 'ready', business, count: state.items.length },
    retry,
  };
}
