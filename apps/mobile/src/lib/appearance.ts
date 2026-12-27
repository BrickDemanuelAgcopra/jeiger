/**
 * Light, Dark or the phone's own setting (owner, 2026-12-26, TASK-304).
 *
 * `ThemeProvider` has always taken all three and deliberately keeps the choice
 * in memory; remembering it is the app's job, and this is it — a viewer
 * preference in the one store the app allows itself (`secure-store.ts`).
 *
 * The choice is also handed to React Native's `Appearance`, so what the system
 * draws for the app (a date picker, the keyboard, an alert) matches. `system`
 * hands it back.
 */

import { Appearance } from 'react-native';
import type { SchemePreference } from '@jeiger/ui-native';

import { loadPreference, savePreference } from './session/secure-store';

const NAME = 'appearance';

/** Dark until somebody chooses: the owner's default (TASK-117t, ADR-012). */
export const DEFAULT_APPEARANCE: SchemePreference = 'dark';

export const APPEARANCE_OPTIONS = [
  { id: 'light', label: 'Light' },
  { id: 'dark', label: 'Dark' },
  { id: 'system', label: 'System' },
] as const satisfies readonly { readonly id: SchemePreference; readonly label: string }[];

function applyToSystem(scheme: SchemePreference): void {
  Appearance.setColorScheme(scheme === 'system' ? 'unspecified' : scheme);
}

/** The remembered choice. Never throws: a store that cannot be read is the default. */
export async function loadAppearance(): Promise<SchemePreference> {
  const stored = await loadPreference(NAME).catch(() => null);
  const scheme = APPEARANCE_OPTIONS.find((option) => option.id === stored)?.id;
  const chosen = scheme ?? DEFAULT_APPEARANCE;
  applyToSystem(chosen);
  return chosen;
}

export function rememberAppearance(scheme: SchemePreference): void {
  applyToSystem(scheme);
  void savePreference(NAME, scheme);
}
