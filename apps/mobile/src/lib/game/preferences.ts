/**
 * Viewer preferences the arena remembers (P63 · TASK-063).
 *
 * Two of them — mute, and "show me the 2D view" — and neither is a product
 * rule: a preference is what a viewer chose, and `rps.render_mode` is what the
 * platform wants (PRD §12 q353). `apps/web` keeps the same two in
 * `localStorage`; a phone keeps them in the keychain through
 * `session/secure-store.ts`, the one store this app allows itself.
 *
 * ## The shape is `useSyncExternalStore`
 *
 * A module-level value with subscribers rather than component state, for the
 * reason `session-store.ts` gives: the soundboard reads the mute flag outside
 * any component, and two screens that each held their own copy would disagree
 * the moment one of them wrote. Hydration from the keychain happens once, on
 * the first subscription, and publishes when it lands; until then the default
 * is `false`, which is the right first frame for both preferences.
 */

import { useSyncExternalStore } from 'react';

import { loadPreference, savePreference } from '../session/secure-store';

export interface BooleanPreference {
  /** The current value, re-rendering the caller when it changes. */
  use(): boolean;
  /** The current value, from anywhere. */
  read(): boolean;
  write(value: boolean): void;
}

const values = new Map<string, boolean>();
const hydrating = new Set<string>();
const listeners = new Map<string, Set<() => void>>();

function publish(name: string): void {
  for (const listener of listeners.get(name) ?? []) listener();
}

function hydrate(name: string): void {
  if (hydrating.has(name)) return;
  hydrating.add(name);
  void (async () => {
    const stored = await loadPreference(name);
    // A write that raced the read wins: it is the newer decision.
    if (stored !== null && !values.has(name)) {
      values.set(name, stored === 'on');
      publish(name);
    }
  })();
}

/** A named boolean preference, persisted as `on` or absent. */
export function definePreference(name: string): BooleanPreference {
  const read = (): boolean => values.get(name) ?? false;
  const subscribe = (listener: () => void): (() => void) => {
    let set = listeners.get(name);
    if (set === undefined) {
      set = new Set();
      listeners.set(name, set);
    }
    set.add(listener);
    hydrate(name);
    return () => {
      set.delete(listener);
    };
  };

  return {
    use: () => useSyncExternalStore(subscribe, read, read),
    read,
    write(value) {
      values.set(name, value);
      publish(name);
      void savePreference(name, value ? 'on' : null);
    },
  };
}

/** Test seam: forget every value and every pending hydration. */
export function resetPreferencesForTests(): void {
  values.clear();
  hydrating.clear();
  listeners.clear();
}
