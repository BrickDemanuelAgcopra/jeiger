/**
 * `Idempotency-Key` for the routes that require one.
 *
 * CLAUDE.md: "Idempotency keys required on payment/invitation endpoints", and
 * `@RequiresIdempotencyKey()` is what makes the header mandatory on them. The
 * three this app reaches are the invitation answer, the send, and an
 * organizer's decision on a round — each of which does something that must not
 * happen twice: spends a single-use token, mails a set of links, moves an event
 * out of a state.
 *
 * ## The key belongs to the decision, not to the request
 *
 * That is the whole point, and it is the easy thing to get wrong. Minting a key
 * inside the sending function would give a retry a *new* key, which is the same
 * as having no key at all. So a screen mints one when the person makes the
 * choice and holds it — `useIdempotencyKey` — so that tapping Approve, losing
 * the connection and tapping Approve again sends the same key and records one
 * answer. A later visit to the screen is a new decision and gets a new key.
 *
 * ## Why not a UUID
 *
 * `crypto.randomUUID` does not exist on Hermes, and `expo-crypto` is a native
 * module to pull in for a value that has to be *unique*, not unguessable: the
 * server uses it only to recognise a retry, and it is scoped to one route and
 * one caller. Time plus randomness is the right amount of machinery — the same
 * reasoning `app/messages/[conversationId].tsx` gives for its client token.
 *
 * The shape matches what the API accepts (`[A-Za-z0-9_.:-]{8,255}`).
 */

import { useCallback, useRef } from 'react';

export function newIdempotencyKey(): string {
  const stamp = Date.now().toString(36);
  const noise = `${Math.random().toString(36).slice(2, 10)}${Math.random().toString(36).slice(2, 6)}`;
  return `m-${stamp}-${noise}`;
}

/**
 * One key per decision, reused across retries of that decision.
 *
 * `next()` mints a key and remembers it; `retry()` returns the remembered one.
 * A screen calls `next()` when the person commits and `retry()` if it has to
 * send the same thing again after a failure.
 */
export function useIdempotencyKey(): {
  readonly next: () => string;
  readonly retry: () => string;
} {
  const held = useRef<string | null>(null);

  const next = useCallback(() => {
    const key = newIdempotencyKey();
    held.current = key;
    return key;
  }, []);

  const retry = useCallback(() => held.current ?? newIdempotencyKey(), []);

  return { next, retry };
}
