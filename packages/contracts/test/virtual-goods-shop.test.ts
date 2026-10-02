/**
 * What the shop, the inventory and the arena draw from the catalogue
 * (P102c · TASK-102c · `RPS-8`).
 */

import { describe, expect, it } from 'vitest';
import * as fc from 'fast-check';

import {
  cosmeticsLookup,
  DEFAULT_EMOTE_IDS,
  DEFAULT_SEAT_COSMETICS,
  inventorySections,
  isEquipped,
  SEEDED_DEFAULT_COSMETICS,
  sendableEmotes,
  shopEntryOf,
  shopSections,
  VIRTUAL_GOOD_KINDS,
  virtualGoodComplianceViolations,
  type ShopInput,
  type VirtualGood,
} from '../src/index.js';

let next = 0;
function item(overrides: Partial<VirtualGood> & Pick<VirtualGood, 'sku' | 'kind'>): VirtualGood {
  next += 1;
  return {
    id: String(next),
    name: overrides.sku,
    description: '',
    rarity: 'common',
    dropRate: null,
    priceCoins: null,
    defaultOwned: false,
    active: true,
    assets: {},
    ...overrides,
  };
}

const NIGHT = item({
  sku: 'default',
  kind: 'arena_theme',
  defaultOwned: true,
  assets: { floor: '#0f1117', grid: '#2a2f3d', accent: '#8b5cf6' },
});
const PHOBOS = item({
  sku: 'phobos',
  kind: 'arena_theme',
  priceCoins: 300,
  assets: { floor: '#140b0b', grid: '#3d1f1f', accent: '#f59e0b' },
});
const EMBER = item({ sku: 'ember', kind: 'skin', priceCoins: 150, assets: { glow: '#ff6a3d' } });
const CROWN = item({ sku: 'crown', kind: 'badge', priceCoins: 900, assets: { glyph: '👑' } });
const WAVE = item({ sku: 'wave', kind: 'emote', defaultOwned: true, assets: { glyph: '👋' } });
const DROP_ONLY = item({ sku: 'comet', kind: 'animation', assets: { animation: 'fireworks' } });

function view(overrides: Partial<ShopInput> = {}): ShopInput {
  return {
    eligibility: { allowed: true, reason: null },
    coins: { balance: 200 },
    catalogue: [NIGHT, WAVE, PHOBOS, EMBER, CROWN, DROP_ONLY],
    owned: [],
    equipped: { arena_theme: null, skin: null, animation: null, badge: null },
    ...overrides,
  };
}

describe('shopEntryOf', () => {
  it('a free default is owned and never for sale, to anybody', () => {
    const entry = shopEntryOf(view(), NIGHT);
    expect(entry).toMatchObject({ owned: true, buyable: false, giftable: false });
  });

  it('an item on sale is buyable while not owned, and affordable while the balance covers it', () => {
    expect(shopEntryOf(view(), EMBER)).toMatchObject({ buyable: true, affordable: true });
    expect(shopEntryOf(view(), PHOBOS)).toMatchObject({ buyable: true, affordable: false });
    expect(shopEntryOf(view({ owned: [EMBER.id] }), EMBER)).toMatchObject({
      owned: true,
      buyable: false,
      affordable: false,
      // Owning it does not stop buying it for somebody else.
      giftable: true,
    });
  });

  it('an unpriced item is neither bought nor gifted (a drop, PRD §12 q1015)', () => {
    expect(shopEntryOf(view(), DROP_ONLY)).toMatchObject({ buyable: false, giftable: false });
  });

  it('the age gate closes buying and gifting, and leaves what is owned owned', () => {
    for (const reason of ['age', 'age_unknown'] as const) {
      const gated = view({ eligibility: { allowed: false, reason }, owned: [EMBER.id] });
      for (const each of gated.catalogue) {
        const entry = shopEntryOf(gated, each);
        expect(entry.buyable).toBe(false);
        expect(entry.affordable).toBe(false);
        expect(entry.giftable).toBe(false);
      }
      expect(shopEntryOf(gated, EMBER).owned).toBe(true);
    }
  });

  it('affordable implies buyable, buyable implies not owned — over any balance and ownership', () => {
    fc.assert(
      fc.property(
        fc.integer({ min: 0, max: 5_000 }),
        fc.subarray([PHOBOS.id, EMBER.id, CROWN.id]),
        fc.boolean(),
        (balance, owned, allowed) => {
          const input = view({
            coins: { balance },
            owned,
            eligibility: { allowed, reason: allowed ? null : 'age' },
          });
          for (const each of input.catalogue) {
            const entry = shopEntryOf(input, each);
            if (entry.affordable) expect(entry.buyable).toBe(true);
            if (entry.buyable) expect(entry.owned).toBe(false);
            if (entry.affordable) expect(each.priceCoins! <= balance).toBe(true);
          }
        },
      ),
    );
  });
});

describe('isEquipped', () => {
  it('the default arena is on while no arena is equipped, and off once another is', () => {
    expect(isEquipped(view(), NIGHT)).toBe(true);
    const phobos = view({
      owned: [PHOBOS.id],
      equipped: { ...view().equipped, arena_theme: PHOBOS.id },
    });
    expect(isEquipped(phobos, NIGHT)).toBe(false);
    expect(isEquipped(phobos, PHOBOS)).toBe(true);
  });

  it('an empty slot other than the arena shows nothing, and an emote is never “equipped”', () => {
    expect(isEquipped(view(), EMBER)).toBe(false);
    expect(isEquipped(view(), WAVE)).toBe(false);
  });
});

describe('shopSections and inventorySections', () => {
  it('group by kind in the catalogue’s kind order, keeping the API’s order within a kind', () => {
    const sections = shopSections(view());
    expect(sections.map((section) => section.kind)).toStrictEqual(
      VIRTUAL_GOOD_KINDS.filter((kind) => sections.some((section) => section.kind === kind)),
    );
    expect(sections[0]!.entries.map((entry) => entry.item.sku)).toStrictEqual([
      'default',
      'phobos',
    ]);
  });

  it('the inventory is what is owned: the defaults and the inventory rows', () => {
    const owned = inventorySections(view({ owned: [CROWN.id] }));
    expect(
      owned.flatMap((section) => section.entries.map((entry) => entry.item.sku)),
    ).toStrictEqual(['default', 'wave', 'crown']);
    expect(owned.map((section) => section.kind)).toStrictEqual(['arena_theme', 'emote', 'badge']);
  });

  it('never reaches for an ES2023 copy method (the phone runs Hermes)', () => {
    const proto = Array.prototype as unknown as Record<string, unknown>;
    const saved = { toSorted: proto['toSorted'], toReversed: proto['toReversed'] };
    delete proto['toSorted'];
    delete proto['toReversed'];
    try {
      expect(shopSections(view()).length).toBeGreaterThan(0);
      expect(inventorySections(view()).length).toBeGreaterThan(0);
      expect(sendableEmotes(cosmeticsLookup([WAVE]))).toHaveLength(DEFAULT_EMOTE_IDS.length);
    } finally {
      proto['toSorted'] = saved.toSorted;
      proto['toReversed'] = saved.toReversed;
    }
  });
});

describe('cosmeticsLookup', () => {
  it('resolves every drawable kind from the catalogue, the badge named by the item', () => {
    const lookup = cosmeticsLookup([PHOBOS, EMBER, CROWN]);
    expect(lookup.arena('phobos')).toStrictEqual({ sku: 'phobos', ...PHOBOS.assets });
    expect(lookup.glow('ember')).toBe('#ff6a3d');
    expect(lookup.badge('crown')).toStrictEqual({ glyph: '👑', label: 'crown' });
    expect(lookup.arena(null)).toBeUndefined();
    expect(lookup.glow('unknown')).toBeUndefined();
  });

  it('draws the seeded defaults with no catalogue at all (the flag off, the gate shut, a failed read)', () => {
    const lookup = cosmeticsLookup();
    expect(lookup.arena('default')?.floor).toBe('#0f1117');
    expect(sendableEmotes(lookup).map((emote) => emote.id)).toStrictEqual([
      ...DEFAULT_SEAT_COSMETICS.emotes,
    ]);
  });

  it('leaves out an item whose assets do not parse, so it draws as the default', () => {
    const odd = item({ sku: 'odd', kind: 'skin', assets: { glow: 'red' } });
    const extra = item({ sku: 'extra', kind: 'badge', assets: { glyph: '⭐', link: 'x' } });
    const lookup = cosmeticsLookup([odd, extra]);
    expect(lookup.glow('odd')).toBeUndefined();
    expect(lookup.badge('extra')).toBeUndefined();
  });

  it('a catalogue row wins over the seeded default of the same SKU', () => {
    const renamed = { ...WAVE, name: 'Hello' };
    expect(cosmeticsLookup([renamed]).emote('wave')?.label).toBe('Hello');
  });

  it('sends only emotes it can draw, in the order given', () => {
    const lookup = cosmeticsLookup([
      item({ sku: 'party', kind: 'emote', assets: { glyph: '🎉' } }),
    ]);
    expect(
      sendableEmotes(lookup, ['party', 'unknown', 'gg']).map((emote) => emote.id),
    ).toStrictEqual(['party', 'gg']);
  });
});

describe('SEEDED_DEFAULT_COSMETICS', () => {
  it('passes the compliance guard as free defaults and covers every default the room relays', () => {
    for (const seeded of SEEDED_DEFAULT_COSMETICS) {
      expect(
        virtualGoodComplianceViolations({
          ...seeded,
          description: '',
          dropRate: null,
          priceCoins: null,
          defaultOwned: true,
        }),
      ).toStrictEqual([]);
    }
    const lookup = cosmeticsLookup();
    for (const id of DEFAULT_SEAT_COSMETICS.emotes) expect(lookup.emote(id)).toBeDefined();
    expect(lookup.arena(DEFAULT_SEAT_COSMETICS.arenaSkin)).toBeDefined();
  });
});
