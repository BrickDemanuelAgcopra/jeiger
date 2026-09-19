/**
 * The store session as a screen uses it (P78): whether there is a store, what
 * it sells, which product's sheet is open, and one sentence for how the last
 * purchase went. `onSettled` lets the screen re-read what the purchase changed
 * (the wallet, the subscription) — **a purchase nudges and the API answers**,
 * the P73 rule for pushes, so nothing is patched locally.
 */

import { useCallback, useEffect, useRef, useState } from 'react';
import type { StorePurchaseResult } from '@jeiger/contracts';

import { describeError } from '../api/describe';
import { purchaseSentence } from './purchase-flow';
import { storeSession, type StoreSession } from './store-session';

export interface StoreSessionState {
  /** `undefined` while opening; `null` when there is no store to buy from. */
  readonly session: StoreSession | null | undefined;
  /** The product whose store sheet is open, if any. */
  readonly busy: string | null;
  readonly notice: string | null;
  buy(productId: string, kind: 'subscription' | 'consumable'): Promise<void>;
}

export function useStoreSession(
  onSettled?: (result: StorePurchaseResult) => void,
): StoreSessionState {
  const [session, setSession] = useState<StoreSession | null | undefined>(undefined);
  const [busy, setBusy] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const settled = useRef(onSettled);
  useEffect(() => {
    settled.current = onSettled;
  }, [onSettled]);

  useEffect(() => {
    let live = true;
    void (async () => {
      const opened = await storeSession();
      if (live) setSession(opened);
    })();
    return () => {
      live = false;
    };
  }, []);

  useEffect(() => {
    if (session == null) return undefined;
    return session.subscribe((event) => {
      setBusy(null);
      if (event.type === 'settled') {
        const plan = session.plans.find(
          (entry) => entry.planId === event.result.subscription?.planId,
        );
        setNotice(purchaseSentence(event.result, plan?.name));
        settled.current?.(event.result);
      } else if (event.type === 'failed') {
        setNotice(event.message);
      } else {
        setNotice(null);
      }
    });
  }, [session]);

  const buy = useCallback(
    async (productId: string, kind: 'subscription' | 'consumable') => {
      if (session == null) return;
      setBusy(productId);
      setNotice(null);
      try {
        await session.buy(productId, kind);
      } catch (error) {
        setBusy(null);
        setNotice(describeError(error));
      }
    },
    [session],
  );

  return { session, busy, notice, buy };
}
