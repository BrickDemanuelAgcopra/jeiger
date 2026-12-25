/**
 * What the arena draws each seat's cosmetics with (P102c · TASK-102c ·
 * `RPS-8`; PDD §9.4). Replaces P62's `virtual-goods-stub.ts`.
 *
 * The room reports SKUs — each seat's arena, skin and badge, and the emote
 * ids it relays (P102a, `RpsSeatState`). This file turns a SKU into what the
 * scene paints, through `cosmeticsLookup` over the catalogue the page read
 * (`GET /me/virtual-goods`): an `arena_theme` is the floor, grid and accent;
 * a `skin` is the glow — the ring and the lit joints; nothing changes a hand's
 * shape (the P12b rule: a hand that varied would make a pick harder to read).
 *
 * Without a catalogue — the flag off for this viewer, the age gate shut, a
 * failed read — the lookup still knows the seeded defaults, so the arena
 * draws the default night arena and offers the four free emotes, which is
 * exactly what the room shows and relays for such a seat.
 *
 * The default glow and the danger red are hex here, as the stub's were: the
 * hall reads its colours back resolved, and the pose stays plain data.
 */

import {
  cosmeticsLookup,
  DEFAULT_ARENA_SKIN_ID,
  sendableEmotes,
  type CosmeticItem,
  type CosmeticsLookup,
  type EmoteLook,
} from '@jeiger/contracts';

/** The arena's own glow, for a seat with no `skin` equipped (P62's default ember). */
export const DEFAULT_GLOW = '#ff6a3d';

export interface ArenaSkin {
  readonly id: string;
  /** Floor and grid, as CSS hex. */
  readonly floor: string;
  readonly grid: string;
  /** The ring, lit by the viewer's own skin. */
  readonly glow: string;
  /** The waiting-room accent. */
  readonly accent: string;
}

export interface ArenaCosmetics {
  readonly lookup: CosmeticsLookup;
  /** What this viewer may send: their owned emotes and the free ones. */
  readonly emotes: readonly EmoteLook[];
}

/**
 * The arena's catalogue for one viewer. `emoteIds` is `cosmetics.emotes`
 * from their economy read, or `null` without one (the four defaults).
 */
export function arenaCosmeticsOf(
  catalogue: readonly CosmeticItem[] | null,
  emoteIds: readonly string[] | null,
): ArenaCosmetics {
  const lookup = cosmeticsLookup(catalogue ?? []);
  return { lookup, emotes: sendableEmotes(lookup, emoteIds ?? undefined) };
}

/** The palette for an arena SKU and the viewer's glow SKU, defaults for anything unknown. */
export function arenaSkinFor(
  lookup: CosmeticsLookup,
  arenaSku: string | null,
  glowSku: string | null,
): ArenaSkin {
  const arena = lookup.arena(arenaSku) ?? lookup.arena(DEFAULT_ARENA_SKIN_ID)!;
  return {
    id: arena.sku,
    floor: arena.floor,
    grid: arena.grid,
    accent: arena.accent,
    glow: glowOf(lookup, glowSku),
  };
}

/** A `skin` SKU's glow, or the arena's own. */
export function glowOf(lookup: CosmeticsLookup, sku: string | null): string {
  return lookup.glow(sku) ?? DEFAULT_GLOW;
}
