'use client';

/**
 * A per-viewer convenience remembered in `localStorage`, as an external store
 * (P62 · TASK-062).
 *
 * Two of the arena's controls — mute, and "show the 2D view" — are viewer
 * preferences, not product rules: nothing the server decides by, and nothing
 * CLAUDE.md forbids in `localStorage` (tokens are). They are read through
 * `useSyncExternalStore` so that a component neither reads storage during
 * render (the server has none, and the two would hydrate differently) nor
 * sets state inside an effect; the server snapshot is the default, and the
 * client re-renders once with the remembered value.
 *
 * Every storage access is wrapped: a private window throws, and a preference
 * that cannot be remembered is still honoured for the page's lifetime.
 */

import { useSyncExternalStore } from 'react';

export interface Preference {
  read(): boolean;
  write(value: boolean): void;
  subscribe(listener: () => void): () => void;
  /** The hook: the remembered value on the client, the default on the server. */
  use(): boolean;
}

export function definePreference(key: string, fallback = false): Preference {
  const listeners = new Set<() => void>();
  let inMemory: boolean | undefined;

  const read = (): boolean => {
    if (inMemory !== undefined) return inMemory;
    try {
      const raw = globalThis.localStorage?.getItem(key);
      return raw === null || raw === undefined ? fallback : raw === 'true';
    } catch {
      return fallback;
    }
  };

  const write = (value: boolean): void => {
    inMemory = value;
    try {
      globalThis.localStorage?.setItem(key, value ? 'true' : 'false');
    } catch {
      // Honoured for this page; not remembered.
    }
    for (const listener of listeners) listener();
  };

  const subscribe = (listener: () => void): (() => void) => {
    listeners.add(listener);
    return () => {
      listeners.delete(listener);
    };
  };

  return {
    read,
    write,
    subscribe,
    use: () => useSyncExternalStore(subscribe, read, () => fallback),
  };
}
