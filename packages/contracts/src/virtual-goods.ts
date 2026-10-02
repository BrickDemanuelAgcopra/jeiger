/**
 * The RPS virtual-goods economy (P102 · TASK-102a · PRD `RPS-8`; PDD §9.4;
 * ADR-146).
 *
 * Cosmetics only, earned or bought with coins — **no cash prizes, no wagering,
 * no cash-out** (PRD §2, `RPS-8`). Everything three processes must agree about
 * lives here as data and pure functions: the API decides with them, the game
 * server relays by them, and the clients draw by them (P59's rule).
 *
 * Four rules carry the non-gambling posture, and each is a shape rather than a
 * promise:
 *
 * 1. **The compliance guard** (`virtualGoodComplianceViolations`) refuses any
 *    catalogue item whose kind is not cosmetic, whose words or asset keys speak
 *    of cash, redemption, transfer or wagering, or which describes a container
 *    of random contents. The API runs it on every administrator write **and**
 *    again on every purchase and gift, so a row edited by hand is still refused.
 * 2. **There is no transfer.** `COIN_LEDGER_REASONS` has no `transfer` and no
 *    request schema names a coin recipient; the one thing that reaches another
 *    person is a cosmetic gift — the sender's coins buy the recipient an item
 *    (PDD §9.4 "non-transferable except cosmetic gifting"). An owned item never
 *    moves.
 * 3. **Randomness is never paid for.** A `dropRate` is a chance of a *free*
 *    item when a game ends; nothing sells a random outcome (legal checklist B1).
 * 4. **Earning is participation, not a prize.** Both players of a game decided
 *    by play earn the same coins whoever won (`earnsFromGame`; checklist A4;
 *    PRD §12 q1014).
 */

import { z } from 'zod';

import { EntityIdSchema, IsoDateTimeSchema } from './primitives.js';
import {
  RPS_VICTORY_ANIMATIONS,
  RpsEmoteIdSchema,
  RpsVictoryAnimationSchema,
  type RpsVictoryAnimation,
} from './rps-view-state.js';

/*
 * ---------------------------------------------------------------------------
 * The catalogue
 * ---------------------------------------------------------------------------
 */

/**
 * PRD `RPS-8` / feature map §13: "cosmetic skins, hand/arena themes, victory
 * animations, emotes, badges". The design rule holds — skins change floor and
 * glow only, never the hands (P12b) — so an `arena_theme` is the floor, grid
 * and accent and a `skin` is the glow (the ring and the lit joints). PRD §12
 * q1013.
 */
export const VIRTUAL_GOOD_KINDS = ['arena_theme', 'skin', 'animation', 'emote', 'badge'] as const;
export const VirtualGoodKindSchema = z.enum(VIRTUAL_GOOD_KINDS);
export type VirtualGoodKind = z.infer<typeof VirtualGoodKindSchema>;

export const VIRTUAL_GOOD_RARITIES = ['common', 'rare', 'epic', 'legendary'] as const;
export const VirtualGoodRaritySchema = z.enum(VIRTUAL_GOOD_RARITIES);
export type VirtualGoodRarity = z.infer<typeof VirtualGoodRaritySchema>;

/** What an inventory row says about how it was obtained. */
export const VIRTUAL_GOOD_SOURCES = ['purchase', 'gift', 'drop', 'grant'] as const;
export const VirtualGoodSourceSchema = z.enum(VIRTUAL_GOOD_SOURCES);
export type VirtualGoodSource = z.infer<typeof VirtualGoodSourceSchema>;

/**
 * The slots a player equips one item into. Emotes are not a slot: a seat may
 * send every emote it owns (and the default ones).
 */
export const EQUIP_SLOTS = ['arena_theme', 'skin', 'animation', 'badge'] as const;
export const EquipSlotSchema = z.enum(EQUIP_SLOTS);
export type EquipSlot = z.infer<typeof EquipSlotSchema>;

/**
 * The victory animations a client knows how to draw; an asset names one of
 * these. The list is `rps-view-state.ts`'s, which the view state also names.
 */
export const VICTORY_ANIMATIONS = RPS_VICTORY_ANIMATIONS;
export const VictoryAnimationSchema = RpsVictoryAnimationSchema;
export type VictoryAnimation = RpsVictoryAnimation;

/**
 * A SKU is also the id the room and the clients use for the item, so it obeys
 * `RpsEmoteIdSchema`'s shape for every kind: one namespace, one rule.
 */
export const VirtualGoodSkuSchema = RpsEmoteIdSchema;

const HexColorSchema = z.string().regex(/^#[0-9a-f]{6}$/u, 'Expected a lower-case #rrggbb colour');
/** One grapheme-ish of display text: an emoji or a few characters, never a sentence. */
const GlyphSchema = z.string().min(1).max(8);

/** Per-kind assets. `.strict()`: an asset key nobody draws is a key somebody could misuse. */
export const VIRTUAL_GOOD_ASSET_SCHEMAS = {
  arena_theme: z
    .object({ floor: HexColorSchema, grid: HexColorSchema, accent: HexColorSchema })
    .strict(),
  skin: z.object({ glow: HexColorSchema }).strict(),
  animation: z.object({ animation: VictoryAnimationSchema }).strict(),
  emote: z.object({ glyph: GlyphSchema }).strict(),
  badge: z.object({ glyph: GlyphSchema }).strict(),
} as const satisfies Record<VirtualGoodKind, z.ZodType>;

export const VirtualGoodSchema = z
  .object({
    id: EntityIdSchema,
    sku: VirtualGoodSkuSchema,
    kind: VirtualGoodKindSchema,
    name: z.string().min(1).max(60),
    description: z.string().max(280),
    rarity: VirtualGoodRaritySchema,
    /** The chance, per decided game, that this item drops free. `null`: never drops. */
    dropRate: z.number().min(0).max(1).nullable(),
    /** Coins to buy it. `null`: not sold. */
    priceCoins: z.int().positive().nullable(),
    /** Everyone owns it without an inventory row (the free defaults). */
    defaultOwned: z.boolean(),
    active: z.boolean(),
    assets: z.record(z.string(), z.unknown()),
  })
  .strict();
export type VirtualGood = z.infer<typeof VirtualGoodSchema>;

/*
 * ---------------------------------------------------------------------------
 * The compliance guard (PDD §9.4: "rejects any catalog item with cash-out
 * semantics")
 * ---------------------------------------------------------------------------
 */

export const VIRTUAL_GOOD_COMPLIANCE_REASONS = [
  /** The kind is not one of the cosmetic kinds. */
  'not_cosmetic',
  /** Words or keys of cash value, redemption, transfer or wagering. */
  'cash_out_semantics',
  /** Words or keys of a container with random contents (a loot box). */
  'paid_randomness',
  /** The assets do not match the kind's schema (an unknown key included). */
  'invalid_assets',
  /** A free default that also carries a price or a drop rate. */
  'default_priced',
  /** The active catalogue's drop rates add up to more than one. */
  'drop_rates_exceed_one',
] as const;
export type VirtualGoodComplianceReason = (typeof VIRTUAL_GOOD_COMPLIANCE_REASONS)[number];

export interface VirtualGoodComplianceViolation {
  readonly reason: VirtualGoodComplianceReason;
  readonly detail: string;
}

/**
 * Whole words, matched on tokens: `bet` refuses "bet" but not "alphabet". A
 * cosmetic has no business naming money, so the list is broad on purpose and
 * a false refusal costs an administrator a rename.
 */
export const CASH_OUT_TERMS: readonly string[] = [
  'bet',
  'bets',
  'betting',
  'cash',
  'cashout',
  'cashable',
  'convert',
  'convertible',
  'crypto',
  'currency',
  'dollar',
  'dollars',
  'euro',
  'euros',
  'exchange',
  'exchangeable',
  'gamble',
  'gambling',
  'giftcard',
  'jackpot',
  'lottery',
  'money',
  'nft',
  'payout',
  'prize',
  'prizes',
  'raffle',
  'redeem',
  'redeemable',
  'redemption',
  'refundable',
  'resale',
  'resell',
  'sell',
  'stake',
  'stakes',
  'tradable',
  'trade',
  'tradeable',
  'transfer',
  'transferable',
  'voucher',
  'wager',
  'withdraw',
  'withdrawal',
  'winnings',
];

export const RANDOM_CONTAINER_TERMS: readonly string[] = [
  'chest',
  'contents',
  'crate',
  'gacha',
  'lootbox',
  'loot',
  'mystery',
  'odds',
  'pool',
  'random',
  'spin',
];

/** Lower-case word tokens, splitting camelCase, snake_case, kebab-case and punctuation. */
export function complianceTokens(text: string): string[] {
  return text
    .replace(/([a-z0-9])([A-Z])/gu, '$1 $2')
    .toLowerCase()
    .split(/[^a-z0-9]+/u)
    .filter((token) => token.length > 0);
}

/** Every string an item carries — its words, its asset keys and asset values, recursively. */
function textsOf(value: unknown, into: string[] = []): string[] {
  if (typeof value === 'string') into.push(value);
  else if (Array.isArray(value)) for (const entry of value) textsOf(entry, into);
  else if (value !== null && typeof value === 'object') {
    for (const [key, entry] of Object.entries(value)) {
      into.push(key);
      textsOf(entry, into);
    }
  }
  return into;
}

/** What the guard reads: the catalogue fields an administrator writes. */
export interface VirtualGoodComplianceInput {
  readonly sku: string;
  readonly kind: string;
  readonly name: string;
  readonly description: string;
  readonly dropRate: number | null;
  readonly priceCoins: number | null;
  readonly defaultOwned: boolean;
  readonly assets: unknown;
}

/** Everything wrong with one item. Empty means it may be stored and sold. */
export function virtualGoodComplianceViolations(
  item: VirtualGoodComplianceInput,
): VirtualGoodComplianceViolation[] {
  const violations: VirtualGoodComplianceViolation[] = [];
  const add = (reason: VirtualGoodComplianceReason, detail: string): void =>
    void violations.push({ reason, detail });

  const kind = VirtualGoodKindSchema.safeParse(item.kind);
  if (!kind.success) add('not_cosmetic', `kind ${JSON.stringify(item.kind)}`);

  const tokens = new Set(
    textsOf([item.sku, item.name, item.description, item.assets]).flatMap(complianceTokens),
  );
  const cash = CASH_OUT_TERMS.filter((term) => tokens.has(term));
  if (cash.length > 0) add('cash_out_semantics', cash.join(', '));
  const random = RANDOM_CONTAINER_TERMS.filter((term) => tokens.has(term));
  if (random.length > 0) add('paid_randomness', random.join(', '));

  if (kind.success) {
    const assets = VIRTUAL_GOOD_ASSET_SCHEMAS[kind.data].safeParse(item.assets);
    if (!assets.success) {
      add('invalid_assets', assets.error.issues.map((issue) => issue.message).join('; '));
    }
  }

  if (item.defaultOwned && (item.priceCoins !== null || item.dropRate !== null)) {
    add('default_priced', 'a free default is neither sold nor dropped');
  }

  return violations;
}

/** The catalogue-wide rule: the active drop rates are one probability distribution (with "nothing"). */
export function virtualGoodCatalogueViolations(
  items: readonly Pick<VirtualGood, 'sku' | 'dropRate' | 'active'>[],
): VirtualGoodComplianceViolation[] {
  const total = items
    .filter((item) => item.active && item.dropRate !== null)
    .reduce((sum, item) => sum + (item.dropRate ?? 0), 0);
  // A tolerance for float sums such as 0.1 + 0.2.
  return total > 1 + 1e-9
    ? [{ reason: 'drop_rates_exceed_one', detail: `active drop rates sum to ${total}` }]
    : [];
}

/*
 * ---------------------------------------------------------------------------
 * The coin ledger (PDD §13: "append-only `coin_ledger` with balance snapshots")
 * ---------------------------------------------------------------------------
 */

/**
 * Why a coin balance moved. **No `transfer`**: coins never move between
 * accounts (PDD §9.4).
 *
 * - `earn` — a game decided by play (`virtual_goods.earn_rules`).
 * - `purchase` — coins bought with money (P102b).
 * - `spend` — an item bought for oneself or as a gift.
 * - `refund` — a spend given back (an item the platform withdrew).
 * - `adjustment` — an administrator's credit, audited.
 * - `revoke` — coins a refunded or charged-back money purchase takes back (P102b).
 */
export const COIN_LEDGER_REASONS = [
  'earn',
  'purchase',
  'spend',
  'refund',
  'adjustment',
  'revoke',
] as const;
export const CoinLedgerReasonSchema = z.enum(COIN_LEDGER_REASONS);
export type CoinLedgerReason = z.infer<typeof CoinLedgerReasonSchema>;

/** The sign every reason's delta carries — the database CHECK says the same. */
export const COIN_REASON_SIGN: Readonly<Record<CoinLedgerReason, 1 | -1>> = {
  earn: 1,
  purchase: 1,
  spend: -1,
  refund: 1,
  adjustment: 1,
  revoke: -1,
};

export const CoinLedgerRowSchema = z
  .object({
    id: z.string().min(1),
    reason: CoinLedgerReasonSchema,
    delta: z.int().refine((delta) => delta !== 0, 'A ledger row moves something'),
    balanceAfter: z.int().nonnegative(),
    reference: z.string().nullable(),
    createdAt: IsoDateTimeSchema,
  })
  .strict();
export type CoinLedgerRow = z.infer<typeof CoinLedgerRowSchema>;

export interface CoinLedgerViolation {
  readonly rule: string;
  readonly detail: string;
}

/**
 * Everything that must be true of one account's coins.
 *
 * The database enforces the row-level half (CHECKs, the append-only trigger,
 * the advisory lock every write takes); this is the whole of it, for the
 * integration suite and the property test.
 *
 * @param ledger every row for the account, in insertion order.
 */
export function coinLedgerViolations(input: {
  readonly balance: number;
  readonly ledger: readonly Pick<CoinLedgerRow, 'reason' | 'delta' | 'balanceAfter'>[];
}): CoinLedgerViolation[] {
  const violations: CoinLedgerViolation[] = [];
  const add = (rule: string, detail: string): void => void violations.push({ rule, detail });

  if (input.balance < 0) add('balance_non_negative', `balance ${input.balance}`);
  let running = 0;
  for (const [index, row] of input.ledger.entries()) {
    if (row.delta === 0) add('delta_non_zero', `row ${index}`);
    if (Math.sign(row.delta) !== COIN_REASON_SIGN[row.reason]) {
      add('delta_sign_matches_reason', `row ${index}: ${row.reason} with delta ${row.delta}`);
    }
    running += row.delta;
    if (running < 0) add('running_non_negative', `row ${index}: ${running}`);
    if (row.balanceAfter !== running) {
      add(
        'balance_after_chain',
        `row ${index}: balance_after ${row.balanceAfter}, running ${running}`,
      );
    }
  }
  if (running !== input.balance) {
    add('balance_matches_ledger', `balance ${input.balance}, ledger sum ${running}`);
  }
  return violations;
}

/*
 * ---------------------------------------------------------------------------
 * Earning
 * ---------------------------------------------------------------------------
 */

/**
 * `virtual_goods.earn_rules`. **No default** (PRD §12 q1014): how many coins a
 * game is worth is a product decision, and until an administrator makes it a
 * decided game earns nothing.
 */
export const VirtualGoodsEarnRulesSchema = z
  .object({
    /** Coins each player earns from one game decided by play. */
    perGame: z.int().min(0).max(10_000),
    /** The most coins one account earns in a UTC day. */
    dailyCap: z.int().min(0).max(1_000_000),
  })
  .strict();
export type VirtualGoodsEarnRules = z.infer<typeof VirtualGoodsEarnRulesSchema>;

/** The PRD §12.1 #6 decision; `virtual_goods.min_age_years` may raise it, never lower it. */
export const VIRTUAL_GOODS_MIN_AGE_FLOOR = 18;

/**
 * Whether a finished game earns anything: decided **by play** — a winner, no
 * forfeit, no fallback. A forfeit would pay the player who walked away as much
 * as the one who stayed, and a fallback is the platform's outage, not a game.
 */
export function earnsFromGame(game: {
  readonly winner: string | null;
  readonly forfeitedBy: string | null;
  readonly fallbackReason: string | null;
}): boolean {
  return game.winner !== null && game.forfeitedBy === null && game.fallbackReason === null;
}

/** The coins one game earns one account, after what it already earned today. */
export function earnAmount(rules: VirtualGoodsEarnRules, earnedToday: number): number {
  return Math.max(0, Math.min(rules.perGame, rules.dailyCap - Math.max(0, earnedToday)));
}

/**
 * The free item one decided game drops, or `null`.
 *
 * One roll in `[0, 1)` against the active droppable items laid end to end in
 * SKU order (deterministic for a given roll). Landing on an item already owned
 * drops nothing — a duplicate is not converted into anything else.
 */
export function pickDrop<T extends Pick<VirtualGood, 'id' | 'sku' | 'dropRate' | 'active'>>(
  items: readonly T[],
  owned: ReadonlySet<string>,
  roll: number,
): T | null {
  if (!(roll >= 0 && roll < 1)) return null;
  const droppable = items
    .filter((item) => item.active && item.dropRate !== null && item.dropRate > 0)
    .toSorted((a, b) => (a.sku < b.sku ? -1 : a.sku > b.sku ? 1 : 0));
  let edge = 0;
  for (const item of droppable) {
    edge += item.dropRate ?? 0;
    if (roll < edge) return owned.has(item.id) ? null : item;
  }
  return null;
}

/*
 * ---------------------------------------------------------------------------
 * What a seat shows (the room view and the room state)
 * ---------------------------------------------------------------------------
 */

/** The free emotes every seat may send (the P62 stub's four, seeded as defaults). */
export const DEFAULT_EMOTE_IDS = ['wave', 'gg', 'nice', 'hurry'] as const;
/** The arena every seat shows until it equips another (`DEFAULT_ARENA_SKIN_ID`). */
export const DEFAULT_ARENA_THEME_SKU = 'default';

export const RpsSeatCosmeticsSchema = z
  .object({
    /** An `arena_theme` SKU. */
    arenaSkin: VirtualGoodSkuSchema,
    /** A `skin` SKU, or `null` for the arena's own glow. */
    skin: VirtualGoodSkuSchema.nullable(),
    /** The equipped animation's `VICTORY_ANIMATIONS` key, or `null`. */
    victoryAnimation: VictoryAnimationSchema.nullable(),
    /** A `badge` SKU, or `null`. */
    badge: VirtualGoodSkuSchema.nullable(),
    /** Every emote id this seat may send; the room drops any other. */
    emotes: z.array(RpsEmoteIdSchema).max(200).readonly(),
  })
  .strict();
export type RpsSeatCosmetics = z.infer<typeof RpsSeatCosmeticsSchema>;

/**
 * `GET /internal/game/rooms/:gameId/cosmetics` — what the room reads **when a
 * seat joins** (PRD §12 q337's question, answered: the room reads it, at join).
 * Not part of `RpsRoomViewSchema`, which every poll of every room re-reads:
 * cosmetics change between games, not between cycles, and the P59/P84c rule
 * keeps the poll at the reads it already makes. Equipping mid-match shows at
 * the next join.
 */
export const RpsRoomCosmeticsSchema = z
  .object({ challenger: RpsSeatCosmeticsSchema, challengee: RpsSeatCosmeticsSchema })
  .strict();
export type RpsRoomCosmetics = z.infer<typeof RpsRoomCosmeticsSchema>;

export const DEFAULT_SEAT_COSMETICS: RpsSeatCosmetics = {
  arenaSkin: DEFAULT_ARENA_THEME_SKU,
  skin: null,
  victoryAnimation: null,
  badge: null,
  emotes: DEFAULT_EMOTE_IDS,
};

/*
 * ---------------------------------------------------------------------------
 * The consumer's API
 * ---------------------------------------------------------------------------
 */

/** Why a consumer's request was refused (the `reason` beside a 4xx). */
export const VIRTUAL_GOODS_REFUSALS = [
  'unknown_item',
  'not_for_sale',
  'already_owned',
  'not_owned',
  'wrong_slot',
  'insufficient_coins',
  'age',
  'age_unknown',
  'recipient_ineligible',
  'self_gift',
  'compliance',
  /** An administrator's new item reuses a SKU. */
  'sku_taken',
] as const;
export type VirtualGoodsRefusal = (typeof VIRTUAL_GOODS_REFUSALS)[number];

/** Whether this account may take part in the economy, and if not, why. */
export const VirtualGoodsEligibilitySchema = z
  .object({
    allowed: z.boolean(),
    reason: z.enum(['age', 'age_unknown']).nullable(),
  })
  .strict();
export type VirtualGoodsEligibility = z.infer<typeof VirtualGoodsEligibilitySchema>;

export const EquippedSchema = z
  .object({
    arena_theme: EntityIdSchema.nullable(),
    skin: EntityIdSchema.nullable(),
    animation: EntityIdSchema.nullable(),
    badge: EntityIdSchema.nullable(),
  })
  .strict();
export type Equipped = z.infer<typeof EquippedSchema>;

export const MeVirtualGoodsSchema = z
  .object({
    eligibility: VirtualGoodsEligibilitySchema,
    coins: z.object({ balance: z.int().nonnegative() }).strict(),
    /** Active items, the free defaults first. */
    catalogue: z.array(VirtualGoodSchema).readonly(),
    /** Ids of the items this account owns by an inventory row (defaults excluded). */
    owned: z.array(EntityIdSchema).readonly(),
    equipped: EquippedSchema,
    cosmetics: RpsSeatCosmeticsSchema,
  })
  .strict();
export type MeVirtualGoods = z.infer<typeof MeVirtualGoodsSchema>;

export const CoinLedgerPageSchema = z
  .object({
    balance: z.int().nonnegative(),
    rows: z.array(CoinLedgerRowSchema).readonly(),
    /** Pass as `before` for the next (older) page; `null` at the end. */
    next: z.string().nullable(),
  })
  .strict();
export type CoinLedgerPage = z.infer<typeof CoinLedgerPageSchema>;

export const VirtualGoodPurchaseRequestSchema = z.object({ itemId: EntityIdSchema }).strict();
export type VirtualGoodPurchaseRequest = z.infer<typeof VirtualGoodPurchaseRequestSchema>;

/** The one transfer there is: an item bought by the sender for the recipient. */
export const VirtualGoodGiftRequestSchema = z
  .object({ itemId: EntityIdSchema, recipientUserId: EntityIdSchema })
  .strict();
export type VirtualGoodGiftRequest = z.infer<typeof VirtualGoodGiftRequestSchema>;

export const VirtualGoodAcquisitionSchema = z
  .object({
    itemId: EntityIdSchema,
    ownerId: EntityIdSchema,
    source: VirtualGoodSourceSchema,
    coinsSpent: z.int().nonnegative(),
    balance: z.int().nonnegative(),
  })
  .strict();
export type VirtualGoodAcquisition = z.infer<typeof VirtualGoodAcquisitionSchema>;

/** Slots to change; an absent slot is left alone, `null` unequips. */
export const VirtualGoodEquipRequestSchema = EquippedSchema.partial()
  .strict()
  .refine((value) => Object.keys(value).length > 0, 'Name at least one slot');
export type VirtualGoodEquipRequest = z.infer<typeof VirtualGoodEquipRequestSchema>;

/*
 * ---------------------------------------------------------------------------
 * The Super Admin's catalogue (`/admin/virtual-goods/items`)
 * ---------------------------------------------------------------------------
 */

export const AdminVirtualGoodCreateSchema = z
  .object({
    sku: VirtualGoodSkuSchema,
    kind: VirtualGoodKindSchema,
    name: z.string().trim().min(1).max(60),
    description: z.string().trim().max(280).default(''),
    rarity: VirtualGoodRaritySchema.default('common'),
    dropRate: z.number().min(0).max(1).nullable().default(null),
    priceCoins: z.int().positive().max(1_000_000).nullable().default(null),
    defaultOwned: z.boolean().default(false),
    active: z.boolean().default(false),
    assets: z.record(z.string(), z.unknown()),
  })
  .strict();
export type AdminVirtualGoodCreate = z.infer<typeof AdminVirtualGoodCreateSchema>;

/** A SKU and a kind never change: an inventory and an equip slot were sold against them. */
export const AdminVirtualGoodUpdateSchema = z
  .object({
    name: z.string().trim().min(1).max(60),
    description: z.string().trim().max(280),
    rarity: VirtualGoodRaritySchema,
    dropRate: z.number().min(0).max(1).nullable(),
    priceCoins: z.int().positive().max(1_000_000).nullable(),
    defaultOwned: z.boolean(),
    active: z.boolean(),
    assets: z.record(z.string(), z.unknown()),
  })
  .partial()
  .strict()
  .refine((value) => Object.keys(value).length > 0, 'Change at least one field');
export type AdminVirtualGoodUpdate = z.infer<typeof AdminVirtualGoodUpdateSchema>;
