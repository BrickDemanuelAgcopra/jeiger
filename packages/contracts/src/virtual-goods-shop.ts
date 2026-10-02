/**
 * What the shop, the inventory and the arena draw from the catalogue
 * (P102c · TASK-102c · PRD `RPS-8`; PDD §9.4; ADR-146).
 *
 * Two clients draw one `GET /me/virtual-goods` answer, and three questions
 * about it could be answered differently by two copies: **is this item mine**
 * (an inventory row, or a free default), **is it on** (an equip slot naming
 * it — or, for the arena, nothing equipped and this is the default), and
 * **may I buy it now** (on sale, not owned, the age gate open). So the
 * answers live here once (P56's rule), and each client keeps only its words.
 *
 * The same holds for the arena: the room reports SKUs (`RpsSeatCosmetics`)
 * and each client must turn a SKU into colours and glyphs. `cosmeticsLookup`
 * does that against the catalogue, parsing every item's assets with its
 * kind's own `.strict()` schema, so an item whose assets a newer API changed
 * shape is "unknown" — drawn as the default — rather than a broken scene.
 *
 * Nothing here prices, earns or decides: every number is the API's.
 *
 * Written without ES2023 copy methods: the phone (Hermes) calls it.
 */

import {
  DEFAULT_ARENA_THEME_SKU,
  DEFAULT_EMOTE_IDS,
  VIRTUAL_GOOD_ASSET_SCHEMAS,
  VIRTUAL_GOOD_KINDS,
  type EquipSlot,
  type MeVirtualGoods,
  type VirtualGood,
  type VirtualGoodKind,
} from './virtual-goods.js';
import type { RpsBadgeLook } from './rps-view-state.js';

/*
 * ---------------------------------------------------------------------------
 * Ownership, equipping, buying
 * ---------------------------------------------------------------------------
 */

/** The slot an item of this kind is equipped into; emotes have none — a seat sends every one it owns. */
export function equipSlotOf(kind: VirtualGoodKind): EquipSlot | null {
  return kind === 'emote' ? null : kind;
}

/** The part of `MeVirtualGoods` the shop reads. */
export type ShopInput = Pick<
  MeVirtualGoods,
  'eligibility' | 'coins' | 'catalogue' | 'owned' | 'equipped'
>;

export interface ShopEntry {
  readonly item: VirtualGood;
  /** An inventory row, or a free default everybody owns. */
  readonly owned: boolean;
  /** `null` for an emote. */
  readonly slot: EquipSlot | null;
  /** In its slot now. The default arena is on while no arena is equipped. */
  readonly equipped: boolean;
  /** On sale for coins, not owned, and the age gate is open. */
  readonly buyable: boolean;
  /** `buyable` and the balance covers the price. */
  readonly affordable: boolean;
  /**
   * May be bought for somebody else: on sale and not a free default, with the
   * gate open for the sender. Whether the *recipient* may receive it is the
   * API's answer (`recipient_ineligible`, PRD §12 q1018).
   */
  readonly giftable: boolean;
}

export function isOwned(view: Pick<ShopInput, 'owned'>, item: VirtualGood): boolean {
  return item.defaultOwned || view.owned.includes(item.id);
}

export function isEquipped(view: Pick<ShopInput, 'equipped'>, item: VirtualGood): boolean {
  const slot = equipSlotOf(item.kind);
  if (slot === null) return false;
  const equipped = view.equipped[slot];
  if (equipped !== null) return equipped === item.id;
  // An empty arena slot shows the default arena (`cosmeticsOf`, P102a).
  return slot === 'arena_theme' && item.sku === DEFAULT_ARENA_THEME_SKU;
}

export function shopEntryOf(view: ShopInput, item: VirtualGood): ShopEntry {
  const owned = isOwned(view, item);
  const onSale = item.active && item.priceCoins !== null && !item.defaultOwned;
  const buyable = onSale && !owned && view.eligibility.allowed;
  return {
    item,
    owned,
    slot: equipSlotOf(item.kind),
    equipped: isEquipped(view, item),
    buyable,
    affordable: buyable && (item.priceCoins ?? Number.POSITIVE_INFINITY) <= view.coins.balance,
    giftable: onSale && view.eligibility.allowed,
  };
}

export interface ShopSection {
  readonly kind: VirtualGoodKind;
  readonly entries: readonly ShopEntry[];
}

/**
 * The catalogue by kind, in `VIRTUAL_GOOD_KINDS` order, each kind in the
 * API's own order (the free defaults first). A kind with nothing in it is
 * left out.
 */
export function shopSections(view: ShopInput): ShopSection[] {
  return sectionsOf(view.catalogue.map((item) => shopEntryOf(view, item)));
}

/** What the person owns, by kind — the inventory screen. */
export function inventorySections(view: ShopInput): ShopSection[] {
  return sectionsOf(
    view.catalogue.map((item) => shopEntryOf(view, item)).filter((entry) => entry.owned),
  );
}

function sectionsOf(entries: readonly ShopEntry[]): ShopSection[] {
  return VIRTUAL_GOOD_KINDS.map((kind) => ({
    kind,
    entries: entries.filter((entry) => entry.item.kind === kind),
  })).filter((section) => section.entries.length > 0);
}

/*
 * ---------------------------------------------------------------------------
 * The arena's lookup: a SKU the room reports → what a client draws
 * ---------------------------------------------------------------------------
 */

export interface ArenaThemeLook {
  readonly sku: string;
  readonly floor: string;
  readonly grid: string;
  readonly accent: string;
}

export interface EmoteLook {
  readonly id: string;
  readonly label: string;
  readonly glyph: string;
}

/** The fields of a catalogue item the lookup reads. */
export type CosmeticItem = Pick<VirtualGood, 'sku' | 'kind' | 'name' | 'assets'>;

export interface CosmeticsLookup {
  /** An `arena_theme` SKU, or `undefined` for one this catalogue does not know. */
  arena(sku: string | null): ArenaThemeLook | undefined;
  /** A `skin` SKU's glow colour, or `undefined`. */
  glow(sku: string | null): string | undefined;
  badge(sku: string | null): RpsBadgeLook | undefined;
  emote(id: string | null): EmoteLook | undefined;
}

/**
 * The free defaults the migration seeds (`1789010430000-CreateVirtualGoods`),
 * for a client that could not read the catalogue — the flag is off for it, the
 * age gate refused it, or the read failed — and must still draw the default
 * arena and send the four default emotes the room relays for everybody
 * (`DEFAULT_SEAT_COSMETICS`). The API's integration suite holds the seed rows
 * to this list.
 */
export const SEEDED_DEFAULT_COSMETICS: readonly CosmeticItem[] = [
  {
    sku: DEFAULT_ARENA_THEME_SKU,
    kind: 'arena_theme',
    name: 'Night arena',
    assets: { floor: '#0f1117', grid: '#2a2f3d', accent: '#8b5cf6' },
  },
  { sku: 'wave', kind: 'emote', name: 'Wave', assets: { glyph: '👋' } },
  { sku: 'gg', kind: 'emote', name: 'GG', assets: { glyph: '🤝' } },
  { sku: 'nice', kind: 'emote', name: 'Nice', assets: { glyph: '🔥' } },
  { sku: 'hurry', kind: 'emote', name: 'Hurry', assets: { glyph: '⏳' } },
];

/**
 * A lookup over the catalogue the viewer read, falling back to the seeded
 * defaults for anything it does not carry. An item whose assets do not parse
 * with its kind's schema is left out, so it draws as the default.
 *
 * The catalogue is the *active* one, so a seat that equipped an item since
 * withdrawn shows the default to an opponent — a cosmetic, never a rule.
 */
export function cosmeticsLookup(catalogue: readonly CosmeticItem[] = []): CosmeticsLookup {
  const arenas = new Map<string, ArenaThemeLook>();
  const glows = new Map<string, string>();
  const badges = new Map<string, RpsBadgeLook>();
  const emotes = new Map<string, EmoteLook>();

  for (const item of [...SEEDED_DEFAULT_COSMETICS, ...catalogue]) {
    switch (item.kind) {
      case 'arena_theme': {
        const assets = VIRTUAL_GOOD_ASSET_SCHEMAS.arena_theme.safeParse(item.assets);
        if (assets.success) arenas.set(item.sku, { sku: item.sku, ...assets.data });
        break;
      }
      case 'skin': {
        const assets = VIRTUAL_GOOD_ASSET_SCHEMAS.skin.safeParse(item.assets);
        if (assets.success) glows.set(item.sku, assets.data.glow);
        break;
      }
      case 'badge': {
        const assets = VIRTUAL_GOOD_ASSET_SCHEMAS.badge.safeParse(item.assets);
        if (assets.success) badges.set(item.sku, { glyph: assets.data.glyph, label: item.name });
        break;
      }
      case 'emote': {
        const assets = VIRTUAL_GOOD_ASSET_SCHEMAS.emote.safeParse(item.assets);
        if (assets.success) {
          emotes.set(item.sku, { id: item.sku, label: item.name, glyph: assets.data.glyph });
        }
        break;
      }
      default:
      // `animation` is a key the room reports directly (`victoryAnimation`).
    }
  }

  return {
    arena: readerOf(arenas),
    glow: readerOf(glows),
    badge: readerOf(badges),
    emote: readerOf(emotes),
  };
}

function readerOf<T>(map: ReadonlyMap<string, T>): (sku: string | null) => T | undefined {
  return (sku) => (sku === null ? undefined : map.get(sku));
}

/**
 * The emotes this viewer may send, in the order the API lists them, each one
 * the lookup can draw — the room drops any other (P102a). Without a catalogue
 * read, the four free defaults.
 */
export function sendableEmotes(
  lookup: CosmeticsLookup,
  ids: readonly string[] = DEFAULT_EMOTE_IDS,
): EmoteLook[] {
  return ids.flatMap((id) => {
    const look = lookup.emote(id);
    return look === undefined ? [] : [look];
  });
}
