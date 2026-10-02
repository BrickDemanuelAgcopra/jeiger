/**
 * What the phone's arena draws each seat's cosmetics with (P102c · TASK-102c ·
 * `RPS-8`; PDD §9.4). Replaces P63's `virtual-goods-stub.ts`; the web's twin
 * is `apps/web/src/lib/game/cosmetics.ts`.
 *
 * The room reports SKUs; `cosmeticsLookup` (`@jeiger/contracts`) turns them
 * into the catalogue's assets, parsed with each kind's schema. An
 * `arena_theme` is the floor, grid and accent; a `skin` is the glow — the ring
 * and the lit joints; nothing changes a hand's shape (the P12b rule).
 *
 * ## The default arena is the theme's; a catalogue arena is its own
 *
 * ADR-012 keeps literal colours out of this app so every screen follows the
 * light and dark themes, and P63 drew all three stub arenas as theme tokens.
 * A catalogue item is different: its colours are **data** an administrator
 * chose (`#rrggbb`, checked by the compliance guard's asset schema), not a
 * literal in the source, and drawing them is the item. So the free default
 * arena and the default glow stay theme tokens — the arena everybody sees
 * still follows the theme — and an equipped arena or skin paints the
 * catalogue's colours (PRD §12 q1023).
 *
 * Without a catalogue read the lookup knows only the seeded defaults, so the
 * arena draws the theme's arena and offers the four free emotes.
 */

import {
  cosmeticsLookup,
  DEFAULT_ARENA_SKIN_ID,
  sendableEmotes,
  type CosmeticItem,
  type CosmeticsLookup,
  type EmoteLook,
  type RpsViewState,
} from '@jeiger/contracts';
import type { Theme } from '@jeiger/ui-native';

/** What the scene paints with, resolved against the theme and the catalogue. */
export interface ArenaPalette {
  readonly floor: string;
  readonly grid: string;
  /** The ring: the viewer's own glow. */
  readonly glow: string;
  readonly accent: string;
  /** The ring in its last tenth. */
  readonly danger: string;
  /** An unlit hand, and a losing one. */
  readonly hand: string;
  readonly dim: string;
  /** Each hand's lit colour: its seat's skin, or the arena's own glow. */
  readonly hands: { readonly me: string; readonly opponent: string };
}

export interface ArenaCosmetics {
  readonly lookup: CosmeticsLookup;
  /** What this viewer may send: their owned emotes and the free ones. */
  readonly emotes: readonly EmoteLook[];
}

/** The arena's catalogue for one viewer; `null`s without an economy read. */
export function arenaCosmeticsOf(
  catalogue: readonly CosmeticItem[] | null,
  emoteIds: readonly string[] | null,
): ArenaCosmetics {
  const lookup = cosmeticsLookup(catalogue ?? []);
  return { lookup, emotes: sendableEmotes(lookup, emoteIds ?? undefined) };
}

export function arenaPalette(
  lookup: CosmeticsLookup,
  skins: RpsViewState['skins'],
  theme: Theme,
): ArenaPalette {
  const arena = skins.arena === DEFAULT_ARENA_SKIN_ID ? undefined : lookup.arena(skins.arena);
  const glowOf = (sku: string | null): string => lookup.glow(sku) ?? theme.colors.brand;
  const mine = glowOf(skins.glow?.me ?? null);
  return {
    floor: arena?.floor ?? theme.colors.canvas,
    grid: arena?.grid ?? theme.colors.borderStrong,
    accent: arena?.accent ?? theme.colors.uv,
    glow: mine,
    danger: theme.colors.danger,
    hand: theme.colors.foreground,
    dim: theme.colors.foregroundSubtle,
    hands: { me: mine, opponent: glowOf(skins.glow?.opponent ?? null) },
  };
}
