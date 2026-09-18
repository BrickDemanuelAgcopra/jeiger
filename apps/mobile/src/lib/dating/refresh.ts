/**
 * "Something about dating changed — re-read" (P73 · push-driven alerts).
 *
 * A new match, an expiring match, a message from a match or a verification
 * decision arrives as a push whose only data is a `deepLink` (P09's push
 * processor sends nothing else, and a push is never trusted to carry state).
 * While the app is open, the foreground handler turns such a push into this
 * nudge, and every dating screen that is mounted re-reads its own route — the
 * durable answer is always the API's, exactly like the inbox badge and
 * `/ws/notifications`.
 *
 * Module state rather than a React context: the push listener lives outside
 * the tree, and a nudge nobody is listening for is simply dropped.
 */

import { pathFromDeepLink } from '../deep-links';

type Listener = (path: string) => void;

const listeners = new Set<Listener>();

/** Subscribe; returns the unsubscribe. */
export function onDatingChanged(listener: Listener): () => void {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

export function announceDatingChanged(path: string): void {
  for (const listener of listeners) listener(path);
}

/** The paths the dating templates deep-link to (`dating-copy.ts` in the API's seed). */
const DATING_PATH = /^\/(?:messages\/[^/?]+|dating(?:\/[^?]*)?|settings\/verification)(?:\?.*)?$/u;

/**
 * The deep link of a push that concerns dating, as an in-app path, or `null`.
 * Only a link that already resolves through the allow-list counts — a push
 * carrying somebody else's URL nudges nothing.
 */
export function datingPathOf(data: unknown): string | null {
  if (typeof data !== 'object' || data === null) return null;
  const link = (data as Record<string, unknown>)['deepLink'];
  if (typeof link !== 'string') return null;
  const path = pathFromDeepLink(link);
  return path !== null && DATING_PATH.test(path) ? path : null;
}
