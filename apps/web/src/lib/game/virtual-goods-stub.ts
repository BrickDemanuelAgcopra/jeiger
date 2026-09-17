/**
 * The virtual-goods catalogue **stub** (PDD §9.4; PRD RPS-8 — P102 · TASK-102).
 *
 * The arena resolves a seat's `arenaSkin` and an opponent's emote id against
 * a catalogue. That catalogue — `virtual_goods`, `user_inventory`, the coin
 * ledger and the compliance guard — is P102's, behind the `virtual_goods`
 * flag. Until it ships every seat carries `DEFAULT_ARENA_SKIN` (PRD §12 q337)
 * and there is no emote catalogue (q340), so this file is what the client
 * renders with: a handful of ids in the shape the room accepts, and palettes
 * the scene draws with. P102 replaces this module with a read; nothing here
 * is a product rule, and nothing here is bought or earned.
 *
 * The design's own rule holds: **skins change floor and glow only, never the
 * hands** — a hand that varied by skin would make a pick harder to read.
 */

import { RpsEmoteIdSchema } from '@jeiger/contracts';

export interface ArenaSkin {
  readonly id: string;
  /** Floor and grid, as CSS hex. */
  readonly floor: string;
  readonly grid: string;
  /** The ring and the lit joints. */
  readonly glow: string;
  /** The waiting-room accent. */
  readonly accent: string;
}

export const DEFAULT_ARENA_SKIN_ID = 'default';

export const ARENA_SKINS: Readonly<Record<string, ArenaSkin>> = {
  [DEFAULT_ARENA_SKIN_ID]: {
    id: DEFAULT_ARENA_SKIN_ID,
    floor: '#0f1117',
    grid: '#2a2f3d',
    glow: '#ff6a3d',
    accent: '#8b5cf6',
  },
  phobos: { id: 'phobos', floor: '#140b0b', grid: '#3d1f1f', glow: '#ff3d5a', accent: '#f59e0b' },
  tycho: { id: 'tycho', floor: '#070d14', grid: '#173042', glow: '#38bdf8', accent: '#a78bfa' },
};

/** The skin for an id the room reports, or the default for one this build does not know. */
export function arenaSkinOf(id: string | null | undefined): ArenaSkin {
  return ARENA_SKINS[id ?? DEFAULT_ARENA_SKIN_ID] ?? ARENA_SKINS[DEFAULT_ARENA_SKIN_ID]!;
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
