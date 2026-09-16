/**
 * `Idempotency-Key` for the routes that require one.
 *
 * CLAUDE.md: "Idempotency keys required on payment/invitation endpoints", and
 * `@RequiresIdempotencyKey()` is what makes the header mandatory on them. The
 * four this app reaches are the invitation answer, the send, an organizer's
 * decision on a round, and a re-send — each of which does something that must
 * not happen twice: spends a single-use token, mails a set of links, moves an
 * event out of a state, replaces somebody's credential.
 *
 * ## The key belongs to the decision, not to the request
 *
 * That is the whole point, and it is the easy thing to get wrong. Minting a key
 * inside the sending function gives a **retry** a new key, which is the same as
 * having none: tapping Approve, losing the connection and tapping Approve again
 * would then record two answers.
 *
 * So a key is minted per **target** and held for the life of the screen.
 * Retrying the same decision reuses it; a different decision on the same screen
 * — the organizer approving round 2 after round 1 — gets its own. A later visit
 * to the screen is a new decision and a new key, which is the same rule
 * `apps/web` follows by minting into the form at render time.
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
 * One key per decision, for the life of this screen.
 *
 * `keyFor('send')`, `keyFor(`approve:${roundId}`)` — the same target always
 * answers the same key, so a retry replays rather than repeats.
 */
export function useIdempotencyKey(): (target: string) => string {
  const held = useRef<Map<string, string>>(new Map());

  return useCallback((target: string) => {
    const existing = held.current.get(target);
    if (existing !== undefined) return existing;
    const key = newIdempotencyKey();
    held.current.set(target, key);
    return key;
  }, []);
}
