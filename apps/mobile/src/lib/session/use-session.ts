/**
 * The React view of `session-store.ts`.
 *
 * `useSyncExternalStore` rather than a context provider, because the store is
 * already the single source of truth and a provider would be a second copy of
 * it that can disagree during a refresh. React subscribes, re-renders on
 * publish, and that is the whole of it.
 *
 * `getSnapshot` returns the module's object identity, which is what makes this
 * correct: `publish` always constructs a new object, and never mutates the old
 * one, so React's `Object.is` comparison sees a change exactly when there is
 * one.
 */

import { useSyncExternalStore } from 'react';

import { sessionState, subscribeToSession, type SessionState } from './session-store';

/** The current session, re-rendering the caller when it changes. */
export function useSession(): SessionState {
  return useSyncExternalStore(subscribeToSession, sessionState, sessionState);
}

/** True once the keychain has been read — the gate the root layout waits on. */
export function useSessionReady(): boolean {
  return useSession().status !== 'loading';
}
