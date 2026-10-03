/**
 * Whether the phone listens for calls at all (`SOC-3`; TASK-104d — the web
 * layout's `callAvailability()` check, ADR-157 §1).
 *
 * `CallProvider` is mounted only for a signed-in person to whom
 * `GET /calls/availability` answers `available` **here**. Where calling is
 * closed — the shipped state: no provider, the flag off — no socket is opened
 * and no ring is drawn, so a callee in a closed place is not rung into a call
 * they would be refused on answering (PRD §12 q1065).
 *
 * "Here" moves with a phone, so a closed answer is asked again each time the
 * app comes back to the foreground. An open one is kept until sign-out: taking
 * the provider away would drop a call in progress, and the API still asks the
 * flag for the callee's own country at accept. Signing out unmounts it, which
 * closes its socket — the next account must never hear the last one's rings.
 */

import { useEffect, useState, type ReactNode } from 'react';
import { AppState } from 'react-native';

import { callAvailability } from '@/lib/api/calls';
import { useSession } from '@/lib/session/use-session';

import { CallProvider } from './CallProvider';

export function CallGate({ children }: { readonly children: ReactNode }) {
  const signedIn = useSession().status === 'signed-in';
  const [available, setAvailable] = useState(false);

  useEffect(() => {
    if (!signedIn) {
      // oxlint-disable-next-line react/set-state-in-effect -- sign-out forgets the answer
      setAvailable(false);
      return undefined;
    }
    if (available) return undefined;
    let live = true;
    const ask = (): void => {
      void (async () => {
        const answer = await callAvailability();
        if (live && answer?.available === true) setAvailable(true);
      })();
    };
    ask();
    const subscription = AppState.addEventListener('change', (next) => {
      if (next === 'active') ask();
    });
    return () => {
      live = false;
      subscription.remove();
    };
  }, [signedIn, available]);

  return signedIn && available ? <CallProvider>{children}</CallProvider> : children;
}
