/**
 * The virtual-goods consoles (P102d · TASK-102d; `RPS-8`, `MON-1`): the
 * vocabulary held to the contracts in both directions, the legal checklist held
 * to its document, and the actions' wire — what each one sends, where its
 * redirect lands, and how a compliance refusal comes back worded.
 */

import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';

import {
  AdminVirtualGoodCreateSchema,
  COIN_PACK_VIOLATION_REASONS,
  VIRTUAL_GOOD_ASSET_SCHEMAS,
  VIRTUAL_GOOD_COMPLIANCE_REASONS,
  VIRTUAL_GOOD_KINDS,
  type VirtualGood,
} from '@jeiger/contracts';
import { beforeEach, describe, expect, it, vi } from 'vitest';

const apiFetch = vi.fn();
const authorise = vi.fn();
const revalidatePath = vi.fn();
const redirect = vi.fn((to: string) => {
  throw new Error(`NEXT_REDIRECT ${to}`);
});
vi.mock('server-only', () => ({}));
vi.mock('next/navigation', () => ({ redirect: (to: string) => redirect(to) }));
vi.mock('next/cache', () => ({ revalidatePath: (path: string) => revalidatePath(path) }));
vi.mock('@/lib/server/bff', () => ({ forwardedFromHeaders: async () => ({}) }));
vi.mock('@/actions/guard', () => ({ authorise: (...args: unknown[]) => authorise(...args) }));
vi.mock('@/lib/server/api-client', async () => {
  const actual =
    await vi.importActual<typeof import('@/lib/server/api-client')>('@/lib/server/api-client');
  return { ApiError: actual.ApiError, apiFetch: (...args: unknown[]) => apiFetch(...args) };
});

const consoles = await import('@/lib/virtual-goods-consoles');
const { navNodeAt } = await import('@/lib/nav');
const { ApiError } = await import('@/lib/server/api-client');
const actions = await import('@/actions/virtual-goods.actions');

const REPO = resolve(import.meta.dirname, '../../../..');
const read = (path: string): string => readFileSync(resolve(REPO, path), 'utf8');

const PACK = 'cccccccc-0000-4000-8000-000000000001';

function form(fields: Record<string, string>): FormData {
  const data = new FormData();
  for (const [name, value] of Object.entries(fields)) data.set(name, value);
  return data;
}

function item(overrides: Partial<VirtualGood> = {}): VirtualGood {
  return {
    id: '7',
    sku: 'nebula',
    kind: 'arena_theme',
    name: 'Nebula',
    description: '',
    rarity: 'rare',
    dropRate: null,
    priceCoins: 400,
    defaultOwned: false,
    active: true,
    assets: { floor: '#111111', grid: '#222222', accent: '#333333' },
    ...overrides,
  };
}

beforeEach(() => {
  apiFetch.mockReset();
  apiFetch.mockResolvedValue({});
  authorise.mockReset();
  authorise.mockResolvedValue({ ok: true, auth: { token: 'token' } });
  redirect.mockClear();
  revalidatePath.mockClear();
});

describe('the node and the routes behind it', () => {
  it('Virtual Goods is built and asks the key /admin/coin-packs asks', () => {
    const node = navNodeAt('/monetization/virtual-goods');
    expect(node?.built).toBe(true);
    expect(node?.permission).toBe('permission.plan.read');
    const controller = read('apps/api/src/modules/commerce/coins/admin-coin-packs.controller.ts');
    expect(controller).toMatch(
      /@Get\('sales'\)\s*\n\s*@RequiresPermission\('permission\.plan\.read'\)/u,
    );
    expect(controller).toMatch(/@Get\(\)\s*\n\s*@RequiresPermission\('permission\.plan\.read'\)/u);
  });

  it('the catalogue lives on the Games landing, whose keys its routes ask', () => {
    expect(navNodeAt('/games')?.permission).toBe('permission.games.read');
    const controller = read('apps/api/src/modules/game/economy/admin-virtual-goods.controller.ts');
    expect(controller).toContain("const READ = 'permission.games.read';");
    expect(controller).toContain("const MANAGE = 'permission.games.manage';");
    // §40 has no Games child for it, and none was invented (the P55 rule).
    expect(navNodeAt('/games/assets-skins')).toBeUndefined();
  });
});

describe('the guard’s refusals, worded', () => {
  it('words every reason the item guard and the pack guard can give, and no other', () => {
    expect(Object.keys(consoles.ITEM_COMPLIANCE_COPY).toSorted()).toEqual(
      [...VIRTUAL_GOOD_COMPLIANCE_REASONS].toSorted(),
    );
    expect(Object.keys(consoles.PACK_COMPLIANCE_COPY).toSorted()).toEqual(
      [...COIN_PACK_VIOLATION_REASONS].toSorted(),
    );
  });

  it('reads a 422’s violations, words a pack’s as a pack’s, and drops what it does not know', () => {
    const details = {
      reason: 'compliance',
      violations: [
        { reason: 'cash_out_semantics', detail: 'cash' },
        { reason: 'nonsense', detail: 'x' },
        'not an object',
      ],
    };
    expect(consoles.violationsOf(details, 'pack')).toEqual([
      {
        reason: 'cash_out_semantics',
        detail: 'cash',
        sentence: consoles.PACK_COMPLIANCE_COPY.cash_out_semantics,
      },
    ]);
    expect(consoles.violationsOf(details, 'item')[0]?.sentence).toBe(
      consoles.ITEM_COMPLIANCE_COPY.cash_out_semantics,
    );
    // A pack refusal the pack copy lacks falls back to the item's words.
    expect(
      consoles.violationsOf({ violations: [{ reason: 'invalid_assets', detail: 'd' }] }, 'pack')[0]
        ?.sentence,
    ).toBe(consoles.ITEM_COMPLIANCE_COPY.invalid_assets);
    expect(consoles.violationsOf(undefined, 'item')).toEqual([]);
    expect(consoles.violationsOf({ violations: 'no' }, 'item')).toEqual([]);
  });

  it('names a stored row the till would refuse, and passes a clean one', () => {
    const clean = item();
    const cash = item({ id: '8', sku: 'jackpot-floor', name: 'Jackpot' });
    const pricedDefault = item({ id: '9', sku: 'free', defaultOwned: true, priceCoins: 10 });
    const refused = consoles.refusedAtTheTill([clean, cash, pricedDefault]);
    expect(refused.has(clean.id)).toBe(false);
    expect(refused.get(cash.id)?.map((entry) => entry.reason)).toEqual(['cash_out_semantics']);
    expect(refused.get(cash.id)?.[0]?.detail).toBe('jackpot');
    expect(refused.get(pricedDefault.id)?.map((entry) => entry.reason)).toEqual(['default_priced']);
  });
});

describe('assets — one box per key', () => {
  it.each(VIRTUAL_GOOD_KINDS)('%s offers exactly the keys its schema accepts', (kind) => {
    const schema = VIRTUAL_GOOD_ASSET_SCHEMAS[kind];
    expect(consoles.ASSET_FIELDS[kind].map((field) => field.key).toSorted()).toEqual(
      Object.keys(schema.shape).toSorted(),
    );
    expect(consoles.KIND_LABELS[kind].length).toBeGreaterThan(0);
    expect(consoles.KIND_EFFECTS[kind].length).toBeGreaterThan(0);
  });

  it('builds an assets object the schema accepts, lower-casing colours and leaving out blanks', () => {
    const values: Record<string, string> = {
      'asset.floor': '#AABBCC',
      'asset.grid': ' #001122 ',
      'asset.accent': '',
    };
    const assets = consoles.assetsFromForm('arena_theme', (name) => values[name]);
    expect(assets).toEqual({ floor: '#aabbcc', grid: '#001122' });
    // The missing accent is the guard's to name, as invalid assets.
    expect(VIRTUAL_GOOD_ASSET_SCHEMAS.arena_theme.safeParse(assets).success).toBe(false);
    expect(
      consoles.assetsFromForm('animation', (name) =>
        name === 'asset.animation' ? consoles.ANIMATION_OPTIONS[0] : undefined,
      ),
    ).toEqual({ animation: consoles.ANIMATION_OPTIONS[0] });
    expect(consoles.assetsDrawable(item())).toBe(true);
    expect(consoles.assetsDrawable(item({ assets: { floor: 'red' } }))).toBe(false);
  });
});

describe('drop rates', () => {
  it('adds up the active rates, ignores the inactive, and says when they pass one', () => {
    const summary = consoles.dropRateSummary([
      item({ id: '1', dropRate: 0.1 }),
      item({ id: '2', dropRate: 0.2 }),
      item({ id: '3', dropRate: 0.9, active: false }),
      item({ id: '4', dropRate: null }),
    ]);
    expect(summary).toMatchObject({ droppable: 2, exceeds: false });
    expect(consoles.percent(summary.total)).toBe('30%');
    expect(
      consoles.dropRateSummary([item({ id: '1', dropRate: 0.6 }), item({ id: '2', dropRate: 0.5 })])
        .exceeds,
    ).toBe(true);
    expect(consoles.percent(0.025)).toBe('2.5%');
    expect(consoles.percent(0.0001)).toBe('0.01%');
    // The column's six places survive the round trip an edit form makes.
    expect(consoles.percent(0.000123)).toBe('0.0123%');
    expect(consoles.percentValue(0.000123)).toBe(0.0123);
  });
});

describe('the config rows in a sentence', () => {
  it('says unset earning earns nothing, never zero coins (q1014)', () => {
    expect(consoles.earnRulesSentence(undefined)).toMatch(/^Not set, so a game earns nothing/u);
    expect(consoles.earnRulesSentence(null)).toMatch(/^Not set/u);
    expect(consoles.earnRulesSentence({ perGame: 0, dailyCap: 100 })).toMatch(/zero/u);
    expect(consoles.earnRulesSentence({ perGame: 'ten' })).toMatch(/would not read/u);
    expect(consoles.earnRulesSentence({ perGame: 5, dailyCap: 50 })).toBe(
      'Each player of a game decided by play earns 5 coins, winner and loser alike, up to 50 a UTC day.',
    );
    expect(consoles.earnRulesSentence({ perGame: 1, dailyCap: 3 })).toContain('earns 1 coin,');
  });

  it('explains exactly the two virtual_goods rows the catalogue has', () => {
    const catalogue = read('packages/contracts/src/config-keys.ts');
    const keys = [...catalogue.matchAll(/key: '(virtual_goods\.[a-z_]+)'/gu)].map((m) => m[1]);
    expect([...consoles.VIRTUAL_GOODS_CONFIG_KEYS].toSorted()).toEqual(keys.toSorted());
  });
});

describe('the legal sign-off checklist, against its document', () => {
  const document = read(consoles.SIGNOFF_DOCUMENT);

  it('lists exactly the rows the document lists, section by section', () => {
    const rows = [...document.matchAll(/^\| ([A-D]\d) +\|/gmu)].map((m) => m[1]);
    expect(
      consoles.SIGNOFF_SECTIONS.flatMap((section) => section.rows.map((row) => row.id)),
    ).toEqual(rows);
    for (const section of consoles.SIGNOFF_SECTIONS) {
      expect(document).toContain(`### ${section.id}. ${section.title}`);
    }
  });

  it('says signed exactly when the document does', () => {
    expect(document).toContain('**Status: NOT SIGNED. `virtual_goods` stays `disabled`.**');
    expect(consoles.SIGNOFF_SIGNED).toBe(false);
  });

  it('records section E as the document has it', () => {
    for (const jurisdiction of consoles.SIGNOFF_JURISDICTIONS) {
      const answered = (['A', 'B', 'C', 'D'] as const).map((id) =>
        jurisdiction.answered[id] ? 'yes' : 'no',
      );
      expect(document).toMatch(
        new RegExp(
          `^\\| ${jurisdiction.name} \\(\`${jurisdiction.country}\`\\) +\\| ${answered.join(' +\\| ')} +\\|`,
          'mu',
        ),
      );
    }
  });

  it('calls a flag that is on anywhere a contradiction while nothing is signed', () => {
    expect(consoles.flagContradictsSignoff('disabled')).toBe(false);
    expect(consoles.flagContradictsSignoff(undefined)).toBe(false);
    for (const state of ['enabled', 'beta', 'rollout']) {
      expect(consoles.flagContradictsSignoff(state)).toBe(true);
    }
  });
});

describe('redirect outcomes', () => {
  it('reads ?done= through a closed list', () => {
    expect(consoles.outcomeOf('item_created', consoles.ITEM_OUTCOMES)).toBe('Item added.');
    expect(consoles.outcomeOf('pack_priced', consoles.PACK_OUTCOMES)).toBe('Prices saved.');
    for (const done of ['toString', '__proto__', 'pack_priced', undefined, ['item_saved']]) {
      expect(consoles.outcomeOf(done, consoles.ITEM_OUTCOMES)).toBeUndefined();
    }
  });
});

describe('the item actions', () => {
  const fields = {
    sku: 'nebula',
    kind: 'arena_theme',
    name: ' Nebula ',
    description: '',
    rarity: 'rare',
    priceCoins: '400',
    dropRate: '2.5',
    active: 'on',
    'asset.floor': '#111111',
    'asset.grid': '#222222',
    'asset.accent': '#333333',
  };

  it('creates with games.manage, sends the contracts body, and lands on the catalogue', async () => {
    await expect(actions.createVirtualGoodAction(undefined, form(fields))).rejects.toThrow(
      'NEXT_REDIRECT /games?done=item_created',
    );
    expect(authorise).toHaveBeenCalledWith(expect.any(FormData), 'permission.games.manage');
    const call = apiFetch.mock.calls[0]?.[0] as { method: string; path: string; body: unknown };
    expect(call).toMatchObject({ method: 'POST', path: '/admin/virtual-goods/items' });
    expect(call.body).toEqual(
      AdminVirtualGoodCreateSchema.parse({
        sku: 'nebula',
        kind: 'arena_theme',
        name: 'Nebula',
        rarity: 'rare',
        priceCoins: 400,
        dropRate: 0.025,
        active: true,
        assets: { floor: '#111111', grid: '#222222', accent: '#333333' },
      }),
    );
    expect(revalidatePath).toHaveBeenCalledWith('/games');
  });

  it('keeps a drop rate to the column’s six places through the form', async () => {
    await expect(
      actions.createVirtualGoodAction(
        undefined,
        form({ ...fields, dropRate: String(consoles.percentValue(0.000123)) }),
      ),
    ).rejects.toThrow('NEXT_REDIRECT');
    expect(apiFetch.mock.calls[0]?.[0]).toMatchObject({ body: { dropRate: 0.000123 } });
  });

  it('sends an empty price and drop rate as not sold and never drops', async () => {
    await expect(
      actions.createVirtualGoodAction(undefined, form({ ...fields, priceCoins: '', dropRate: '' })),
    ).rejects.toThrow('NEXT_REDIRECT');
    expect(apiFetch.mock.calls[0]?.[0]).toMatchObject({
      body: { priceCoins: null, dropRate: null, defaultOwned: false },
    });
  });

  it('lists every reason the guard gave under one path, worded, and redirects nowhere', async () => {
    apiFetch.mockRejectedValue(
      new ApiError(422, {
        code: 'validation_failed',
        message: 'That item is refused by the compliance guard.',
        fieldErrors: [],
        details: {
          reason: 'compliance',
          violations: [
            { reason: 'cash_out_semantics', detail: 'cash, prize' },
            { reason: 'paid_randomness', detail: 'mystery' },
          ],
        },
      }),
    );
    const result = await actions.createVirtualGoodAction(undefined, form(fields));
    expect(result).toMatchObject({
      ok: false,
      message: 'That item is refused by the compliance guard.',
    });
    expect(result?.ok === false ? result.fieldErrors : []).toEqual([
      {
        path: consoles.COMPLIANCE_PATH,
        code: 'cash_out_semantics',
        message: `${consoles.ITEM_COMPLIANCE_COPY.cash_out_semantics} (cash, prize)`,
      },
      {
        path: consoles.COMPLIANCE_PATH,
        code: 'paid_randomness',
        message: `${consoles.ITEM_COMPLIANCE_COPY.paid_randomness} (mystery)`,
      },
    ]);
    expect(redirect).not.toHaveBeenCalled();
  });

  it('refuses before the API on a bad box, and on a missing permission', async () => {
    const bad = await actions.createVirtualGoodAction(
      undefined,
      form({ ...fields, sku: 'Bad SKU' }),
    );
    expect(bad?.ok).toBe(false);
    expect(apiFetch).not.toHaveBeenCalled();

    authorise.mockResolvedValue({ ok: false, message: 'No.', fieldErrors: [] });
    expect(await actions.createVirtualGoodAction(undefined, form(fields))).toMatchObject({
      ok: false,
      message: 'No.',
    });
    expect(apiFetch).not.toHaveBeenCalled();
  });

  it('edits by the stored id and kind, never sending either as a change', async () => {
    const { sku: _sku, kind: _kind, ...rest } = fields;
    await expect(
      actions.updateVirtualGoodAction(
        undefined,
        form({ ...rest, id: '12', kind: 'skin', 'asset.glow': '#ABCDEF' }),
      ),
    ).rejects.toThrow('NEXT_REDIRECT /games?done=item_saved');
    const call = apiFetch.mock.calls[0]?.[0] as {
      method: string;
      path: string;
      body: Record<string, unknown>;
    };
    expect(call).toMatchObject({ method: 'PATCH', path: '/admin/virtual-goods/items/12' });
    expect(call.body).not.toHaveProperty('sku');
    expect(call.body).not.toHaveProperty('kind');
    // The skin's one box; the arena boxes sent alongside are not its keys.
    expect(call.body['assets']).toEqual({ glow: '#abcdef' });
  });
});

describe('the coin-pack actions', () => {
  it('creates off sale with plan.edit and the store products typed', async () => {
    await expect(
      actions.createCoinPackAction(
        undefined,
        form({ code: 'coins-500', coins: '500', apple: 'jeiger.coins.500', google: '' }),
      ),
    ).rejects.toThrow('NEXT_REDIRECT /monetization/virtual-goods?done=pack_created');
    expect(authorise).toHaveBeenCalledWith(expect.any(FormData), 'permission.plan.edit');
    expect(apiFetch.mock.calls[0]?.[0]).toMatchObject({
      method: 'POST',
      path: '/admin/coin-packs',
      body: { code: 'coins-500', coins: 500, storeProducts: { apple: 'jeiger.coins.500' } },
    });
  });

  it('words a refused code as a pack’s', async () => {
    apiFetch.mockRejectedValue(
      new ApiError(422, {
        code: 'validation_failed',
        message: 'A pack code may not name money or chance.',
        fieldErrors: [],
        details: {
          reason: 'compliance',
          violations: [{ reason: 'paid_randomness', detail: 'mystery' }],
        },
      }),
    );
    const result = await actions.createCoinPackAction(
      undefined,
      form({ code: 'mystery-coins', coins: '10' }),
    );
    expect(result?.ok === false ? result.fieldErrors : []).toEqual([
      {
        path: consoles.COMPLIANCE_PATH,
        code: 'paid_randomness',
        message: `${consoles.PACK_COMPLIANCE_COPY.paid_randomness} (mystery)`,
      },
    ]);
  });

  it('replaces the prices from the lines typed, and refuses a line it cannot read on the field', async () => {
    await expect(
      actions.setCoinPackPricesAction(
        undefined,
        form({ id: PACK, prices: '* USD 499\ngb gbp 399' }),
      ),
    ).rejects.toThrow('NEXT_REDIRECT /monetization/virtual-goods?done=pack_priced');
    expect(apiFetch.mock.calls[0]?.[0]).toMatchObject({
      method: 'PUT',
      path: `/admin/coin-packs/${PACK}/prices`,
      body: {
        prices: [
          { country: null, currency: 'USD', amount: 499 },
          { country: 'GB', currency: 'GBP', amount: 399 },
        ],
      },
    });

    apiFetch.mockClear();
    const bad = await actions.setCoinPackPricesAction(
      undefined,
      form({ id: PACK, prices: 'GB 399' }),
    );
    expect(bad?.ok === false ? bad.fieldErrors[0]?.path : undefined).toBe('prices');
    const twice = await actions.setCoinPackPricesAction(
      undefined,
      form({ id: PACK, prices: 'GB GBP 399\nGB GBP 499' }),
    );
    expect(twice?.ok).toBe(false);
    expect(apiFetch).not.toHaveBeenCalled();
  });

  it('switches sale state alone, maps store products alone, and lands on each outcome', async () => {
    await expect(
      actions.updateCoinPackAction(undefined, form({ id: PACK, active: 'true' })),
    ).rejects.toThrow('NEXT_REDIRECT /monetization/virtual-goods?done=pack_switched');
    expect(apiFetch.mock.calls[0]?.[0]).toMatchObject({ method: 'PATCH', body: { active: true } });
    expect((apiFetch.mock.calls[0]?.[0] as { body: object }).body).not.toHaveProperty(
      'storeProducts',
    );

    apiFetch.mockClear();
    await expect(
      actions.updateCoinPackAction(undefined, form({ id: PACK, apple: '', google: 'coins_500' })),
    ).rejects.toThrow('NEXT_REDIRECT /monetization/virtual-goods?done=pack_mapped');
    expect(apiFetch.mock.calls[0]?.[0]).toMatchObject({
      body: { storeProducts: { google: 'coins_500' } },
    });
    expect((apiFetch.mock.calls[0]?.[0] as { body: object }).body).not.toHaveProperty('active');
  });

  it('refuses a pack it cannot identify, and an empty change', async () => {
    expect(
      (await actions.updateCoinPackAction(undefined, form({ id: 'nope', active: 'true' })))?.ok,
    ).toBe(false);
    expect((await actions.updateCoinPackAction(undefined, form({ id: PACK })))?.ok).toBe(false);
    expect(apiFetch).not.toHaveBeenCalled();
  });
});
