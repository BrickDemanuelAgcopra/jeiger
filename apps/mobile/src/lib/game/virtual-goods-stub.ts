/**
 * The virtual-goods catalogue **stub** (PDD §9.4; PRD RPS-8 — P102 · TASK-102).
 *
 * The arena resolves a seat's `arenaSkin` and an opponent's emote id against
 * a catalogue. That catalogue — `virtual_goods`, `user_inventory`, the coin
 * ledger and the compliance guard — is P102's, behind the `virtual_goods`
 * flag. Until it ships every seat carries `DEFAULT_ARENA_SKIN_ID` (PRD §12
 * q337) and there is no emote catalogue (q340), so this file is what the phone
 * renders with: the same three skin ids and four emote ids `apps/web`'s stub
 * names, so a room relaying either draws the same thing on both surfaces.
 *
 * ## A skin names theme tokens, never colours
 *
 * `check-native-rules.mjs` forbids a literal colour anywhere in this app
 * (ADR-012), and it is right to: a scene painted `#ff6a3d` would not follow
 * the light theme, and the web's stub carries hex only because Tailwind
 * cannot hand a WebGL context a CSS variable. So a skin here is a set of
 * `theme.colors.*` names, resolved by `arenaPalette` at draw time. The
 * design's own rule holds: **skins change floor and glow only, never the
 * hands**.
 */

import { DEFAULT_ARENA_SKIN_ID, RpsEmoteIdSchema } from '@jeiger/contracts';
import type { Theme } from '@jeiger/ui-native';

export type ColorName = keyof Theme['colors'];

export interface ArenaSkin {
  readonly id: string;
  /** Floor and grid. */
  readonly floor: ColorName;
  readonly grid: ColorName;
  /** The ring and the lit joints. */
  readonly glow: ColorName;
  /** The waiting-room accent. */
  readonly accent: ColorName;
}

export const ARENA_SKINS: Readonly<Record<string, ArenaSkin>> = {
  [DEFAULT_ARENA_SKIN_ID]: {
    id: DEFAULT_ARENA_SKIN_ID,
    floor: 'canvas',
    grid: 'borderStrong',
    glow: 'brand',
    accent: 'uv',
  },
  phobos: {
    id: 'phobos',
    floor: 'surfaceSunken',
    grid: 'dangerSoft',
    glow: 'danger',
    accent: 'warning',
  },
  tycho: { id: 'tycho', floor: 'surface', grid: 'infoSoft', glow: 'info', accent: 'uv' },
};

/** The skin for an id the room reports, or the default for one this build does not know. */
export function arenaSkinOf(id: string | null | undefined): ArenaSkin {
  return ARENA_SKINS[id ?? DEFAULT_ARENA_SKIN_ID] ?? ARENA_SKINS[DEFAULT_ARENA_SKIN_ID]!;
}

/** What the scene paints with, resolved against the current theme. */
export interface ArenaPalette {
  readonly floor: string;
  readonly grid: string;
  readonly glow: string;
  readonly accent: string;
  /** The ring in its last tenth. */
  readonly danger: string;
  /** An unlit hand, and a losing one. */
  readonly hand: string;
  readonly dim: string;
}

export function arenaPalette(skin: ArenaSkin, theme: Theme): ArenaPalette {
  return {
    floor: theme.colors[skin.floor],
    grid: theme.colors[skin.grid],
    glow: theme.colors[skin.glow],
    accent: theme.colors[skin.accent],
    danger: theme.colors.danger,
    hand: theme.colors.foreground,
    dim: theme.colors.foregroundSubtle,
  };
}

export interface EmoteEntry {
  /** Matches `RpsEmoteIdSchema`, the rule the room relays by. */
  readonly id: string;
  readonly label: string;
  /** What the opponent's screen shows. Text, not an image, so nothing is loaded. */
  readonly glyph: string;
}

export const EMOTES: readonly EmoteEntry[] = [
  { id: 'wave', label: 'Wave', glyph: '👋' },
  { id: 'gg', label: 'GG', glyph: '🤝' },
  { id: 'nice', label: 'Nice', glyph: '🔥' },
  { id: 'hurry', label: 'Hurry', glyph: '⏳' },
];

for (const emote of EMOTES) RpsEmoteIdSchema.parse(emote.id);

/** The entry for an id the room relayed, or nothing — an unknown id renders nothing. */
export function emoteOf(id: string): EmoteEntry | undefined {
  return EMOTES.find((emote) => emote.id === id);
}
