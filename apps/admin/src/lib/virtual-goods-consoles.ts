/**
 * The virtual-goods consoles' vocabulary (`RPS-8`, `MON-1`; feature map §13,
 * §40 Monetization ▸ Virtual Goods and the Games section's assets and skins;
 * P102d · TASK-102d).
 *
 * Pure, and **not** `server-only`, so the actions, the forms and
 * `test/unit/virtual-goods-consoles.test.ts` read the same words: what each of
 * the compliance guard's refusals means to the person who typed the item, how
 * an item's per-kind asset boxes become the `.strict()` assets object, what the
 * two `virtual_goods.*` config rows mean in a sentence, and the legal sign-off
 * checklist the flag waits on — held to `docs/legal/VIRTUAL-GOODS-SIGNOFF.md` by
 * the unit test, because a second copy of a legal document drifts silently.
 */

import { z } from 'zod';
import {
  COIN_PACK_VIOLATION_REASONS,
  VIRTUAL_GOOD_ASSET_SCHEMAS,
  VIRTUAL_GOOD_COMPLIANCE_REASONS,
  VICTORY_ANIMATIONS,
  VirtualGoodsEarnRulesSchema,
  virtualGoodCatalogueViolations,
  virtualGoodComplianceViolations,
  type CoinPackViolationReason,
  type VirtualGood,
  type VirtualGoodComplianceReason,
  type VirtualGoodKind,
} from '@jeiger/contracts';

/*
 * ---------------------------------------------------------------------------
 * The guard's refusals, worded
 * ---------------------------------------------------------------------------
 */

/** What each item refusal means, and what to do about it. Swept against the contracts list. */
export const ITEM_COMPLIANCE_COPY: Readonly<Record<VirtualGoodComplianceReason, string>> = {
  not_cosmetic: 'Only the five cosmetic kinds can be catalogued.',
  cash_out_semantics:
    'A cosmetic may not speak of money, redemption, transfer or wagering — rename it.',
  paid_randomness: 'A cosmetic may not describe a container of random contents — rename it.',
  invalid_assets: 'The assets do not match what this kind draws.',
  default_priced: 'A free default is owned by everyone, so it is neither sold nor dropped.',
  drop_rates_exceed_one:
    'The active items’ drop rates would add up to more than one — lower a rate or take an item off.',
};

/** What each coin-pack refusal means. */
export const PACK_COMPLIANCE_COPY: Readonly<Record<CoinPackViolationReason, string>> = {
  cash_out_semantics: 'A pack’s code may not speak of money or cashing out — rename it.',
  paid_randomness: 'A pack holds a fixed number of coins; its code may not promise chance.',
};

const ComplianceViolationSchema = z.object({
  reason: z.enum([...VIRTUAL_GOOD_COMPLIANCE_REASONS, ...COIN_PACK_VIOLATION_REASONS]),
  detail: z.string(),
});

export interface WordedViolation {
  readonly reason: VirtualGoodComplianceReason | CoinPackViolationReason;
  readonly detail: string;
  readonly sentence: string;
}

/**
 * The guard's reasons from a 422's `details.violations`, worded. An entry
 * whose reason is not on either list is dropped rather than shown raw: the
 * API's own message is still on the form.
 */
export function violationsOf(details: unknown, kind: 'item' | 'pack'): WordedViolation[] {
  if (typeof details !== 'object' || details === null) return [];
  const list = (details as { violations?: unknown }).violations;
  if (!Array.isArray(list)) return [];
  return list.flatMap((entry) => {
    const parsed = ComplianceViolationSchema.safeParse(entry);
    if (!parsed.success) return [];
    const { reason, detail } = parsed.data;
    const sentence =
      kind === 'pack' && reason in PACK_COMPLIANCE_COPY
        ? PACK_COMPLIANCE_COPY[reason as CoinPackViolationReason]
        : ITEM_COMPLIANCE_COPY[reason as VirtualGoodComplianceReason];
    return [{ reason, detail, sentence }];
  });
}

/** The field path an action files a guard refusal under, so the form lists them together. */
export const COMPLIANCE_PATH = 'compliance';

/*
 * ---------------------------------------------------------------------------
 * Assets — one box per key the kind draws
 * ---------------------------------------------------------------------------
 */

export interface AssetField {
  /** The asset key, and the form field's name after {@link ASSET_FIELD_PREFIX}. */
  readonly key: string;
  readonly label: string;
  readonly input: 'color' | 'glyph' | 'animation';
}

export const ASSET_FIELD_PREFIX = 'asset.';

/** Exactly the keys `VIRTUAL_GOOD_ASSET_SCHEMAS` accepts per kind; the unit test holds them equal. */
export const ASSET_FIELDS: Readonly<Record<VirtualGoodKind, readonly AssetField[]>> = {
  arena_theme: [
    { key: 'floor', label: 'Floor colour', input: 'color' },
    { key: 'grid', label: 'Grid colour', input: 'color' },
    { key: 'accent', label: 'Accent colour', input: 'color' },
  ],
  skin: [{ key: 'glow', label: 'Glow colour', input: 'color' }],
  animation: [{ key: 'animation', label: 'Victory animation', input: 'animation' }],
  emote: [{ key: 'glyph', label: 'Glyph', input: 'glyph' }],
  badge: [{ key: 'glyph', label: 'Glyph', input: 'glyph' }],
};

export const KIND_LABELS: Readonly<Record<VirtualGoodKind, string>> = {
  arena_theme: 'Arena theme',
  skin: 'Skin',
  animation: 'Victory animation',
  emote: 'Emote',
  badge: 'Badge',
};

/** What each kind changes in the arena (PRD §12 q1013), for the create form's hint. */
export const KIND_EFFECTS: Readonly<Record<VirtualGoodKind, string>> = {
  arena_theme: 'The floor, grid and accent of the seat’s arena. Never the hands.',
  skin: 'The glow — the ring and the lit joints.',
  animation: 'What plays when the seat wins, from a fixed list the clients can draw.',
  emote: 'A glyph the seat may send during a match; its SKU is the emote id.',
  badge: 'A glyph beside the seat’s name.',
};

export const ANIMATION_OPTIONS = VICTORY_ANIMATIONS;

/**
 * The assets object for a kind, from the form's boxes. Colours are
 * lower-cased (the schema's `#rrggbb` is lower-case and a colour input answers
 * lower-case anyway); an empty box is left out so the guard names it as
 * missing rather than as a blank colour.
 */
export function assetsFromForm(
  kind: VirtualGoodKind,
  value: (name: string) => string | undefined,
): Record<string, string> {
  const assets: Record<string, string> = {};
  for (const field of ASSET_FIELDS[kind]) {
    const raw = value(`${ASSET_FIELD_PREFIX}${field.key}`)?.trim();
    if (raw === undefined || raw.length === 0) continue;
    assets[field.key] = field.input === 'color' ? raw.toLowerCase() : raw;
  }
  return assets;
}

/** One asset's value as typed, for an edit form's default. */
export function assetValue(item: Pick<VirtualGood, 'assets'>, key: string): string {
  const value = item.assets[key];
  return typeof value === 'string' ? value : '';
}

/** Whether an item's assets parse for its kind — what every client draws by. */
export function assetsDrawable(item: Pick<VirtualGood, 'kind' | 'assets'>): boolean {
  return VIRTUAL_GOOD_ASSET_SCHEMAS[item.kind].safeParse(item.assets).success;
}

/*
 * ---------------------------------------------------------------------------
 * The catalogue as the till sees it
 * ---------------------------------------------------------------------------
 */

/**
 * What the guard would say of each stored item **now** — the API runs it again
 * at every purchase and gift, so a row edited by hand is refused at the till
 * and the console should say so before a buyer finds out. Keyed by item id;
 * an item the guard passes is absent.
 */
export function refusedAtTheTill(
  items: readonly VirtualGood[],
): ReadonlyMap<string, readonly WordedViolation[]> {
  const refused = new Map<string, readonly WordedViolation[]>();
  for (const item of items) {
    const violations = virtualGoodComplianceViolations(item);
    if (violations.length === 0) continue;
    refused.set(
      item.id,
      violations.map((violation) => ({
        reason: violation.reason,
        detail: violation.detail,
        sentence: ITEM_COMPLIANCE_COPY[violation.reason],
      })),
    );
  }
  return refused;
}

export interface DropRateSummary {
  /** The active items' drop rates added up — the chance some item drops after a decided game. */
  readonly total: number;
  readonly droppable: number;
  readonly exceeds: boolean;
}

export function dropRateSummary(items: readonly VirtualGood[]): DropRateSummary {
  const droppable = items.filter((item) => item.active && item.dropRate !== null);
  const total = droppable.reduce((sum, item) => sum + (item.dropRate ?? 0), 0);
  return {
    total,
    droppable: droppable.length,
    exceeds: virtualGoodCatalogueViolations(items).length > 0,
  };
}

/** A probability as the percentage an operator types, to the column's six places. */
export function percentValue(rate: number): number {
  return Math.round(rate * 1_000_000) / 10_000;
}

/** A probability as a percentage an operator reads. */
export function percent(rate: number): string {
  return `${String(percentValue(rate))}%`;
}

/*
 * ---------------------------------------------------------------------------
 * The two config rows
 * ---------------------------------------------------------------------------
 */

export const VIRTUAL_GOODS_CONFIG_KEYS = [
  'virtual_goods.min_age_years',
  'virtual_goods.earn_rules',
] as const;

/** `virtual_goods.earn_rules` in a sentence — unset is "nothing is earned", never zero (q1014). */
export function earnRulesSentence(value: unknown): string {
  if (value === undefined || value === null) {
    return 'Not set, so a game earns nothing. Coins come only from coin packs until somebody sets it.';
  }
  const rules = VirtualGoodsEarnRulesSchema.safeParse(value);
  if (!rules.success) return 'Stored in a shape the API would not read, so a game earns nothing.';
  const { perGame, dailyCap } = rules.data;
  if (perGame === 0 || dailyCap === 0) return 'Set to zero, so a game earns nothing.';
  return `Each player of a game decided by play earns ${String(perGame)} coin${perGame === 1 ? '' : 's'}, winner and loser alike, up to ${String(dailyCap)} a UTC day.`;
}

/*
 * ---------------------------------------------------------------------------
 * The legal sign-off checklist (`docs/legal/VIRTUAL-GOODS-SIGNOFF.md`)
 * ---------------------------------------------------------------------------
 */

export const SIGNOFF_DOCUMENT = 'docs/legal/VIRTUAL-GOODS-SIGNOFF.md';

export interface SignoffSection {
  readonly id: 'A' | 'B' | 'C' | 'D';
  readonly title: string;
  /** Row ids and a one-line paraphrase; the document holds the question as counsel reads it. */
  readonly rows: readonly { readonly id: string; readonly summary: string }[];
}

export const SIGNOFF_SECTIONS: readonly SignoffSection[] = [
  {
    id: 'A',
    title: 'Is it gambling, a lottery or a game of chance?',
    rows: [
      { id: 'A1', summary: 'A match that decides who pays for a date' },
      { id: 'A2', summary: 'Commit-reveal RPS: skill, chance or mixed' },
      { id: 'A3', summary: 'The 50/50 fallback' },
      { id: 'A4', summary: 'Coins earned by playing — a prize competition?' },
    ],
  },
  {
    id: 'B',
    title: 'The goods and the coins',
    rows: [
      { id: 'B1', summary: 'Drop rates and rarity — a loot box?' },
      { id: 'B2', summary: 'Coins as stored value or e-money' },
      { id: 'B3', summary: 'Cosmetic gifting as a transfer of value' },
      { id: 'B4', summary: 'What the purchase screen must disclose' },
      { id: 'B5', summary: 'Refunds of unspent coins, and on erasure' },
    ],
  },
  {
    id: 'C',
    title: 'Who may buy',
    rows: [
      { id: 'C1', summary: 'Whether 18 is the right minimum age' },
      { id: 'C2', summary: 'Stated birthdate or verified identity' },
    ],
  },
  {
    id: 'D',
    title: 'Stores and payments',
    rows: [
      { id: 'D1', summary: 'App Store and Play rules for digital goods' },
      { id: 'D2', summary: 'Web purchase through Stripe beside the stores' },
    ],
  },
];

export interface SignoffJurisdiction {
  readonly country: string;
  readonly name: string;
  /** Section E's columns: whether every row of A–D is answered for this jurisdiction. */
  readonly answered: Readonly<Record<SignoffSection['id'], boolean>>;
}

/** Section E, as recorded. Nothing is signed: the flag stays `disabled`. */
export const SIGNOFF_JURISDICTIONS: readonly SignoffJurisdiction[] = [
  { country: 'CA', name: 'Canada', answered: { A: false, B: false, C: false, D: false } },
];

/** The document's status line, as recorded. */
export const SIGNOFF_SIGNED = false;

/**
 * Whether the flag's state agrees with the checklist: on anywhere while
 * nothing is signed is a contradiction the page states in so many words.
 */
export function flagContradictsSignoff(state: string | undefined): boolean {
  return !SIGNOFF_SIGNED && state !== undefined && state !== 'disabled';
}

/*
 * ---------------------------------------------------------------------------
 * What a write's redirect lands on (`?done=`)
 * ---------------------------------------------------------------------------
 */

export const ITEM_OUTCOMES = {
  item_created: 'Item added.',
  item_saved: 'Item saved.',
} as const;

export const PACK_OUTCOMES = {
  pack_created: 'Pack created, off sale. Price it, then put it on sale.',
  pack_priced: 'Prices saved.',
  pack_mapped: 'Store products saved.',
  pack_switched: 'Sale state changed.',
} as const;

/** The sentence for a `?done=` value, read through a closed list; anything else is nothing. */
export function outcomeOf<T extends Record<string, string>>(
  done: string | string[] | undefined,
  outcomes: T,
): T[keyof T] | undefined {
  return typeof done === 'string' && Object.hasOwn(outcomes, done)
    ? outcomes[done as keyof T]
    : undefined;
}
