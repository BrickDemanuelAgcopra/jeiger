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
 * ## The default arena is the arena's own
 *
 * The free arena and the default glow are drawn from the design tokens inside
 * the arena page (TASK-302), so nothing is named for them here: a glow nobody
 * equipped is `null`. A catalogue item's colours are **data** an administrator
 * chose (`#rrggbb`, checked by the compliance guard's asset schema), not a
 * literal in the source, and drawing them is the item (PRD §12 q1023).
 *
 * Without a catalogue read the lookup knows only the seeded defaults, so the
 * arena is the default one and offers the four free emotes.
 */

import {
  cosmeticsLookup,
  DEFAULT_ARENA_SKIN_ID,
  sendableEmotes,
  type CosmeticItem,
  type CosmeticsLookup,
  type EmoteLook,
  type PhoneArenaScene,
  type RpsViewState,
} from '@jeiger/contracts';

/** What the arena paints with: the room's theme and each seat's glow. */
export type ArenaScene = Pick<PhoneArenaScene, 'skin' | 'hands'>;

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

/** An arena or a glow this catalogue does not know is the default one. */
export function arenaScene(lookup: CosmeticsLookup, skins: RpsViewState['skins']): ArenaScene {
  const arena = lookup.arena(skins.arena) ?? lookup.arena(DEFAULT_ARENA_SKIN_ID)!;
  const glowOf = (sku: string | null | undefined): string | null =>
    lookup.glow(sku ?? null) ?? null;
  const mine = glowOf(skins.glow?.me);
  return {
    skin: {
      id: arena.sku,
      floor: arena.floor,
      grid: arena.grid,
      accent: arena.accent,
      glow: mine,
    },
    hands: { me: mine, opponent: glowOf(skins.glow?.opponent) },
  };
}
