import type { RpsClientMessage, RpsHandKind } from '@jeiger/contracts';
import { useCallback, useEffect, useRef, useState } from 'react';

/**
 * What a player asked to do, before it is a message.
 *
 * The three intents mirror the three members of `RpsClientMessage` one for one,
 * and there is no fourth: a component cannot ask for anything the room does not
 * accept.
 */
export type RpsIntent =
  { kind: 'commit'; pick: RpsHandKind } | { kind: 'reveal' } | { kind: 'emote'; emote: string };

/**
 * Turns an intent into the message that goes to the room.
 *
 * **This package holds no crypto and never sees a nonce.** A commit is
 * `sha256(pick ‖ nonce)` (PDD §9.2) and the nonce has to survive until the
 * reveal, which means it belongs to the client app's secure storage
 * (`expo-secure-store` on mobile, per CLAUDE.md), not to a design-system
 * component that is unmounted whenever the screen changes. So the composer is
 * supplied by the caller — P62 on the web, P63 on mobile — and this layer only
 * decides *when* to ask for one.
 *
 * It may be asynchronous: hashing and a secure-store write both are, and the
 * button shows the design's "Sealing…" state while it resolves.
 */
export type RpsMessageComposer = (
  intent: RpsIntent,
) => RpsClientMessage | Promise<RpsClientMessage>;

export interface RpsSender {
  /** Compose and emit. A second call while one is in flight is ignored. */
  send: (intent: RpsIntent) => void;
  /** True between the ask and the emit — the button's loading state. */
  pending: boolean;
  /**
   * The composer refused or threw. Surfaced rather than swallowed: a commit
   * that silently failed would leave the player believing they had picked, and
   * a missed window forfeits the cycle (`RPS-3`).
   */
  error: Error | null;
}

/**
 * Compose-then-emit, with the in-flight state the design draws.
 *
 * Deliberately guards against a double send. The pick window is thirty minutes
 * and a commit is final, so a double-tap that produced two commits — with two
 * different nonces — would leave the client unable to reveal against the one
 * the server kept.
 */
export function useRpsSender(
  compose: RpsMessageComposer,
  onMessage: (message: RpsClientMessage) => void,
): RpsSender {
  const [pending, setPending] = useState(false);
  const [error, setError] = useState<Error | null>(null);

  // A ref as well as state: two taps in the same frame both read `pending` as
  // false, because React has not re-rendered in between.
  const inFlight = useRef(false);
  const mounted = useRef(true);
  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
    };
  }, []);

  const send = useCallback(
    (intent: RpsIntent) => {
      if (inFlight.current) return;
      inFlight.current = true;
      setPending(true);
      setError(null);

      void (async () => {
        try {
          const message = await compose(intent);
          onMessage(message);
        } catch (cause) {
          if (mounted.current) {
            setError(cause instanceof Error ? cause : new Error(String(cause)));
          }
        } finally {
          inFlight.current = false;
          if (mounted.current) setPending(false);
        }
      })();
    },
    [compose, onMessage],
  );

  return { send, pending, error };
}
