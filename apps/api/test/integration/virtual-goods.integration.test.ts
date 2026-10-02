/* oxlint-disable no-await-in-loop -- steps here run in an order the assertions depend on;
   the concurrent cases use `Promise.all` on purpose. */
/**
 * The RPS virtual-goods economy against PostgreSQL (P102a · `RPS-8`;
 * PDD §9.4; ADR-146).
 *
 * TASK-102's acceptance — "compliance-guard tests; ledger invariants; age gate;
 * equip reflected in room schema" — over the real migration, store and lock:
 *
 *  - the **append-only coin ledger** (UPDATE, DELETE, TRUNCATE refused; the
 *    erasure detach allowed) and the CHECKs (no `transfer`, signs, balance ≥ 0,
 *    a free default neither sold nor dropped, a cosmetic kind);
 *  - the **compliance guard** at the administrator's write *and* at the till,
 *    the catalogue's drop rates, and the audit row;
 *  - the **age gate** (17, unknown, 18, a region that raises it, a stored value
 *    under 18) on buying, gifting (both people), equipping, earning and the
 *    room's read;
 *  - **ledger invariants** (`coinLedgerViolations` over the rows PostgreSQL
 *    holds) after every movement, and under twelve racing purchases;
 *  - **equip → room**: what `cosmeticsOf` answers for the room's join;
 *  - earning (participation, the daily cap, a forfeit, a redelivery, a drop)
 *    and erasure.
 */

import { randomUUID } from 'node:crypto';

import { DataSource } from 'typeorm';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import {
  DEFAULT_EMOTE_IDS,
  DEFAULT_SEAT_COSMETICS,
  SEEDED_DEFAULT_COSMETICS,
  coinLedgerViolations,
  type AdminVirtualGoodCreate,
  type ConfigKey,
  type VirtualGood,
} from '@jeiger/contracts';

import { dataSourceOptionsFrom } from '../../src/infra/database/data-source.options.js';
import { CreateConfigAndAdminAudit1789000000000 } from '../../src/migrations/1789000000000-CreateConfigAndAdminAudit.js';
import { CreateVirtualGoods1789010430000 } from '../../src/migrations/1789010430000-CreateVirtualGoods.js';
import { AuditService } from '../../src/modules/config/audit.service.js';
import { ConfigValueUnavailableError } from '../../src/modules/config/config-store.types.js';
import { EconomyDataRightsContributor } from '../../src/modules/game/economy/economy-data-rights.js';
import {
  VirtualGoodsRefusedError,
  VirtualGoodsService,
} from '../../src/modules/game/economy/virtual-goods.service.js';
import { VirtualGoodsStore } from '../../src/modules/game/economy/virtual-goods.store.js';

const env = {
  DATABASE_URL: process.env['DATABASE_URL'] ?? '',
  DATABASE_POOL_MAX: 20,
  OTEL_SERVICE_NAME: 'jeiger-api-integration',
};

const ANNA = '10210210-aaaa-4aaa-8aaa-102102102101';
const BEN = '10210210-bbbb-4bbb-8bbb-102102102102';
const KID = '10210210-cccc-4ccc-8ccc-102102102103';
const NOBODY = '10210210-dddd-4ddd-8ddd-102102102104';
const ADMIN = '10210210-eeee-4eee-8eee-102102102105';
const NOW = new Date('2026-10-02T12:00:00.000Z');

/** `ConfigStore` as the service reads it: the catalogued default, or a refusal for a key with none. */
class TestConfig {
  readonly values = new Map<string, unknown>();
  readonly byRegion = new Map<string, unknown>();
  async get(key: ConfigKey, context: { region?: string } = {}): Promise<unknown> {
    const regional =
      context.region === undefined ? undefined : this.byRegion.get(`${key}@${context.region}`);
    if (regional !== undefined) return regional;
    if (this.values.has(key)) return this.values.get(key);
    if (key === 'virtual_goods.min_age_years') return 18;
    throw new ConfigValueUnavailableError(key);
  }
}

const flagOff = new Set<string>();
const flags = {
  isOn: async (_key: string, context: { userId?: string }) => !flagOff.has(context.userId ?? ''),
};
const ages = new Map<string, number | undefined>();
const profileAges = { ageYearsOf: async (userId: string) => ages.get(userId) };
const blocks = new Set<string>();
const graph = {
  isBlockedEitherWay: async (a: string, b: string) => blocks.has([a, b].toSorted().join(':')),
  blockedIdsFor: async () => [],
  areFriends: async () => false,
};

let dataSource: DataSource;
let store: VirtualGoodsStore;
let config: TestConfig;
let goods: VirtualGoodsService;
let audit: AuditService;

const refusalOf = async (work: Promise<unknown>): Promise<string> => {
  try {
    await work;
  } catch (error) {
    if (error instanceof VirtualGoodsRefusedError) return error.reason;
    throw error;
  }
  return 'allowed';
};

async function assertInvariants(...userIds: string[]): Promise<void> {
  for (const userId of userIds) {
    const ledger = await store.ledgerOf(userId);
    expect(
      coinLedgerViolations({ balance: await store.balanceOf(userId), ledger }),
      userId,
    ).toEqual([]);
  }
}

async function item(
  draft: Partial<AdminVirtualGoodCreate> & Pick<AdminVirtualGoodCreate, 'sku'>,
): Promise<VirtualGood> {
  return goods.createItem(
    {
      kind: 'arena_theme',
      name: draft.sku,
      description: '',
      rarity: 'common',
      dropRate: null,
      priceCoins: 100,
      defaultOwned: false,
      active: true,
      assets: { floor: '#111111', grid: '#222222', accent: '#333333' },
      ...draft,
    } as AdminVirtualGoodCreate,
    async () => undefined,
  );
}

const grant = (userId: string, amount: number) =>
  goods.credit({
    userId,
    reason: 'adjustment',
    amount,
    reference: 'test',
    idempotencyKey: randomUUID(),
  });

const buy = (userId: string, itemId: string, key: string = randomUUID()) =>
  goods.purchase({ userId, itemId, idempotencyKey: key, context: { now: NOW } });

beforeAll(async () => {
  dataSource = new DataSource(dataSourceOptionsFrom(env));
  await dataSource.initialize();
  await dataSource.query('DROP SCHEMA public CASCADE; CREATE SCHEMA public');
  const runner = dataSource.createQueryRunner();
  for (const Migration of [
    CreateConfigAndAdminAudit1789000000000,
    CreateVirtualGoods1789010430000,
  ]) {
    await new Migration().up(runner);
  }
  await runner.release();
  store = new VirtualGoodsStore(dataSource);
  audit = new AuditService(dataSource);
}, 120_000);

afterAll(async () => {
  if (dataSource.isInitialized) await dataSource.destroy();
});

beforeEach(async () => {
  // TRUNCATE is what the ledger refuses; the suite lifts the trigger for its own reset only.
  await dataSource.query('ALTER TABLE coin_ledger DISABLE TRIGGER USER');
  await dataSource.query(
    'TRUNCATE user_cosmetic_equips, user_inventory, coin_ledger, coin_balances CASCADE',
  );
  await dataSource.query('ALTER TABLE coin_ledger ENABLE TRIGGER USER');
  await dataSource.query(
    'DELETE FROM virtual_goods WHERE NOT default_owned AND sku NOT IN ($1, $2)',
    ['phobos', 'tycho'],
  );
  await dataSource.query(
    'UPDATE virtual_goods SET drop_rate = NULL, price_coins = NULL, active = default_owned',
  );
  config = new TestConfig();
  flagOff.clear();
  blocks.clear();
  ages.clear();
  for (const userId of [ANNA, BEN]) ages.set(userId, 30);
  ages.set(KID, 17);
  goods = new VirtualGoodsService(
    store,
    config as never,
    flags as never,
    profileAges as never,
    graph,
  );
});

describe('the migration', () => {
  it('seeds the P62 stub’s ids: the free defaults on, phobos and tycho off sale and unpriced', async () => {
    const all = await store.items();
    const defaults = all.filter((entry) => entry.defaultOwned).map((entry) => entry.sku);
    expect(defaults.toSorted()).toEqual(['default', ...DEFAULT_EMOTE_IDS].toSorted());
    for (const sku of ['phobos', 'tycho']) {
      expect(all.find((entry) => entry.sku === sku)).toMatchObject({
        active: false,
        priceCoins: null,
      });
    }
  });

  it('seeds exactly the defaults a client draws without a catalogue (P102c)', async () => {
    const seeded = (await store.items())
      .filter((entry) => entry.defaultOwned)
      .map(({ sku, kind, name, assets }) => ({ sku, kind, name, assets }));
    expect(seeded.toSorted((a, b) => a.sku.localeCompare(b.sku))).toEqual(
      SEEDED_DEFAULT_COSMETICS.toSorted((a, b) => a.sku.localeCompare(b.sku)),
    );
  });

  it('keeps the coin ledger append-only, allowing only the erasure detach', async () => {
    await grant(ANNA, 50);
    const refused = async (sql: string) => {
      await expect(dataSource.query(sql)).rejects.toThrow(/append-only/u);
    };
    await refused('UPDATE coin_ledger SET delta = 500');
    await refused('DELETE FROM coin_ledger');
    // CASCADE so the inventory's foreign key is not what refuses it.
    await refused('TRUNCATE coin_ledger CASCADE');
    await refused(`UPDATE coin_ledger SET user_id = NULL, reference = 'x'`);
    await dataSource.query('UPDATE coin_ledger SET user_id = NULL');
    expect(await store.ledgerOf(ANNA)).toEqual([]);
  });

  it('refuses a transfer reason, a wrong sign, an overdraft and a non-cosmetic or priced default', async () => {
    const ledger = (reason: string, delta: number, after: number) =>
      dataSource.query(
        `INSERT INTO coin_ledger (user_id, reason, delta, balance_after) VALUES ($1, $2, $3, $4)`,
        [ANNA, reason, delta, after],
      );
    // `transfer` breaks two CHECKs; PostgreSQL names whichever it evaluates first.
    await expect(ledger('transfer', 5, 5)).rejects.toThrow(
      /coin_ledger_(reason|delta_sign)_check/u,
    );
    await expect(ledger('spend', 5, 5)).rejects.toThrow(/coin_ledger_delta_sign_check/u);
    await expect(ledger('earn', 5, -1)).rejects.toThrow(/coin_ledger_balance_after_check/u);
    await expect(
      dataSource.query(`INSERT INTO coin_balances (user_id, balance) VALUES ($1, -1)`, [ANNA]),
    ).rejects.toThrow(/coin_balances_non_negative/u);
    await expect(
      dataSource.query(
        `INSERT INTO virtual_goods (sku, kind, name) VALUES ('box', 'coin_pack', 'Box')`,
      ),
    ).rejects.toThrow(/virtual_goods_kind_check/u);
    await expect(
      dataSource.query(`UPDATE virtual_goods SET price_coins = 10 WHERE sku = 'wave'`),
    ).rejects.toThrow(/virtual_goods_default_free_check/u);
  });

  it('is reversible', async () => {
    const runner = dataSource.createQueryRunner();
    try {
      await new CreateVirtualGoods1789010430000().down(runner);
      const [row] = (await dataSource.query(
        `SELECT to_regclass('coin_ledger') IS NOT NULL AS exists`,
      )) as {
        exists: boolean;
      }[];
      expect(row?.exists).toBe(false);
    } finally {
      await new CreateVirtualGoods1789010430000().up(runner);
      await runner.release();
    }
  });
});

describe('the compliance guard', () => {
  it('refuses cash-out semantics, paid randomness and bad assets at the administrator’s write', async () => {
    expect(await refusalOf(item({ sku: 'cashy', name: 'Cash out arena' }))).toBe('compliance');
    expect(await refusalOf(item({ sku: 'crate1', name: 'Mystery crate' }))).toBe('compliance');
    expect(
      await refusalOf(
        item({
          sku: 'bad',
          assets: { floor: '#111111', grid: '#222222', accent: '#333333', payout: 1 },
        }),
      ),
    ).toBe('compliance');
    expect(await store.itemBySku('cashy')).toBeNull();
  });

  it('refuses a catalogue whose active drop rates exceed one, and rolls the write back', async () => {
    await item({ sku: 'drop_a', priceCoins: null, dropRate: 0.7 });
    expect(await refusalOf(item({ sku: 'drop_b', priceCoins: null, dropRate: 0.4 }))).toBe(
      'compliance',
    );
    expect(await store.itemBySku('drop_b')).toBeNull();
  });

  it('refuses at the till an item edited around the guard by hand', async () => {
    const skin = await item({ sku: 'red', priceCoins: 10 });
    await dataSource.query(
      `UPDATE virtual_goods SET description = 'Redeemable for cash' WHERE id = $1`,
      [skin.id],
    );
    await grant(ANNA, 10);
    expect(await refusalOf(buy(ANNA, skin.id))).toBe('compliance');
    expect(await store.balanceOf(ANNA)).toBe(10);
  });

  it('writes the audit row in the item’s own transaction, and never changes a SKU or kind', async () => {
    const created = await goods.createItem(
      {
        sku: 'audited',
        kind: 'emote',
        name: 'Audited',
        description: '',
        rarity: 'rare',
        dropRate: null,
        priceCoins: 25,
        defaultOwned: false,
        active: true,
        assets: { glyph: '✨' },
      },
      (manager, saved) =>
        audit.record(
          {
            actorId: ADMIN,
            action: 'virtual_goods.item.create',
            entityType: 'virtual_good',
            entityId: saved.id,
            before: null,
            after: saved,
          },
          manager,
        ),
    );
    const rows = (await dataSource.query(`SELECT action FROM admin_audit WHERE entity_id = $1`, [
      created.id,
    ])) as {
      action: string;
    }[];
    expect(rows.map((row) => row.action)).toEqual(['virtual_goods.item.create']);
    const updated = await goods.updateItem(created.id, { priceCoins: 30 }, async () => undefined);
    expect(updated).toMatchObject({ sku: 'audited', kind: 'emote', priceCoins: 30 });
  });
});

describe('the age gate', () => {
  it('refuses 17 and an unknown age, allows 18, and a region may raise it', async () => {
    const skin = await item({ sku: 'gate', priceCoins: 1 });
    for (const userId of [KID, NOBODY]) await grant(userId, 5);
    ages.set(NOBODY, undefined);
    expect(await refusalOf(buy(KID, skin.id))).toBe('age');
    expect(await refusalOf(buy(NOBODY, skin.id))).toBe('age_unknown');
    ages.set(KID, 18);
    expect(await refusalOf(buy(KID, skin.id))).toBe('allowed');

    config.byRegion.set('virtual_goods.min_age_years@US', 21);
    ages.set(BEN, 19);
    expect((await goods.eligibility(BEN, { region: 'US' })).reason).toBe('age');
    expect((await goods.eligibility(BEN, { region: 'GB' })).allowed).toBe(true);
  });

  it('never goes under 18, whatever is stored', async () => {
    config.values.set('virtual_goods.min_age_years', 16);
    expect((await goods.eligibility(KID)).reason).toBe('age');
  });

  it('gates equipping, and the room shows an under-age player only the defaults', async () => {
    const tycho = (await store.itemBySku('tycho'))!;
    expect(await refusalOf(goods.equip({ userId: KID, request: { arena_theme: tycho.id } }))).toBe(
      'age',
    );
    // Owned and equipped while 18, then the stored birthday is corrected to 17.
    ages.set(KID, 18);
    const theme = await item({ sku: 'kid_theme', priceCoins: 1 });
    await grant(KID, 1);
    await buy(KID, theme.id);
    await goods.equip({ userId: KID, request: { arena_theme: theme.id } });
    ages.set(KID, 17);
    expect((await goods.cosmeticsOf([KID])).get(KID)).toEqual(DEFAULT_SEAT_COSMETICS);
  });
});

describe('coins and buying — ledger invariants', () => {
  it('refuses an overdraft, buys once per key, refuses a second copy, and keeps the invariant', async () => {
    const skin = await item({ sku: 'blue', priceCoins: 40 });
    expect(await refusalOf(buy(ANNA, skin.id))).toBe('insufficient_coins');
    await grant(ANNA, 100);
    const first = await buy(ANNA, skin.id, 'key-1');
    const replay = await buy(ANNA, skin.id, 'key-1');
    expect(first).toMatchObject({ source: 'purchase', coinsSpent: 40, balance: 60 });
    expect(replay).toMatchObject({ coinsSpent: 40, balance: 60 });
    expect(await refusalOf(buy(ANNA, skin.id, 'key-2'))).toBe('already_owned');
    expect(
      (await store.ledgerOf(ANNA)).map((row) => [row.reason, row.delta, row.balanceAfter]),
    ).toEqual([
      ['adjustment', 100, 100],
      ['spend', -40, 60],
    ]);
    await assertInvariants(ANNA);
  });

  it('refuses a default, an unpriced and an inactive item', async () => {
    await grant(ANNA, 100);
    const wave = (await store.itemBySku('wave'))!;
    const phobos = (await store.itemBySku('phobos'))!;
    const retired = await item({ sku: 'retired', active: false });
    expect(await refusalOf(buy(ANNA, wave.id))).toBe('already_owned');
    expect(await refusalOf(buy(ANNA, phobos.id))).toBe('not_for_sale');
    expect(await refusalOf(buy(ANNA, retired.id))).toBe('not_for_sale');
    expect(await refusalOf(buy(ANNA, randomUUID()))).toBe('unknown_item');
    expect(await store.balanceOf(ANNA)).toBe(100);
  });

  it('reads the ledger in insertion order past a digit boundary, and pages it', async () => {
    // Identity values keep counting across TRUNCATE; twelve rows cross 9 → 10 whatever they started at.
    for (let index = 0; index < 12; index += 1) await grant(ANNA, 1);
    const ledger = await store.ledgerOf(ANNA);
    expect(ledger.map((row) => row.balanceAfter)).toEqual(
      Array.from({ length: 12 }, (_, index) => index + 1),
    );
    await assertInvariants(ANNA);
    const first = await goods.ledger(ANNA, null, 5);
    const second = await goods.ledger(ANNA, first.next, 5);
    expect(first.rows.map((row) => row.balanceAfter)).toEqual([12, 11, 10, 9, 8]);
    expect(second.rows.map((row) => row.balanceAfter)).toEqual([7, 6, 5, 4, 3]);
  });

  it('lets twelve racing purchases spend exactly what there is — a claim about the lock', async () => {
    const skins = await Promise.all(
      Array.from({ length: 12 }, (_, index) =>
        item({ sku: `race_${String(index)}`, priceCoins: 10 }),
      ),
    );
    await grant(ANNA, 50);
    const outcomes = await Promise.all(skins.map((skin) => refusalOf(buy(ANNA, skin.id))));
    expect(outcomes.filter((outcome) => outcome === 'allowed')).toHaveLength(5);
    expect(outcomes.filter((outcome) => outcome === 'insufficient_coins')).toHaveLength(7);
    expect(await store.balanceOf(ANNA)).toBe(0);
    expect(await store.inventoryOf(ANNA)).toHaveLength(5);
    await assertInvariants(ANNA);
  });

  it('credits through COIN_WALLET once per key, and refuses a revoke that would overdraw', async () => {
    const key = randomUUID();
    expect(
      await goods.credit({
        userId: BEN,
        reason: 'purchase',
        amount: 300,
        reference: 'txn',
        idempotencyKey: key,
      }),
    ).toEqual({
      balance: 300,
      replayed: false,
    });
    expect(
      (
        await goods.credit({
          userId: BEN,
          reason: 'purchase',
          amount: 300,
          reference: 'txn',
          idempotencyKey: key,
        })
      ).replayed,
    ).toBe(true);
    expect(
      await refusalOf(
        goods.credit({
          userId: BEN,
          reason: 'revoke',
          amount: 301,
          reference: 'refund',
          idempotencyKey: randomUUID(),
        }),
      ),
    ).toBe('insufficient_coins');
    await goods.credit({
      userId: BEN,
      reason: 'revoke',
      amount: 300,
      reference: 'refund',
      idempotencyKey: randomUUID(),
    });
    expect(await store.balanceOf(BEN)).toBe(0);
    await assertInvariants(BEN);
  });
});

describe('cosmetic gifting — the one transfer, and it is not coins', () => {
  it('spends the sender’s coins and gives the recipient the item', async () => {
    const skin = await item({ sku: 'gift_me', priceCoins: 30 });
    await grant(ANNA, 30);
    const receipt = await goods.gift({
      senderId: ANNA,
      recipientUserId: BEN,
      itemId: skin.id,
      idempotencyKey: 'g1',
    });
    expect(receipt).toMatchObject({ ownerId: BEN, source: 'gift', coinsSpent: 30, balance: 0 });
    expect(await store.balanceOf(BEN)).toBe(0);
    expect(await store.ledgerOf(BEN)).toEqual([]);
    expect(await store.inventoryOf(BEN)).toEqual([
      expect.objectContaining({ itemId: skin.id, source: 'gift', giftedBy: ANNA }),
    ]);
    expect(await store.inventoryOf(ANNA)).toEqual([]);
    await assertInvariants(ANNA, BEN);
  });

  it('answers one refusal for an ineligible recipient, whatever the reason, and moves nothing', async () => {
    const skin = await item({ sku: 'gift_no', priceCoins: 5 });
    await grant(ANNA, 50);
    expect(
      await refusalOf(
        goods.gift({ senderId: ANNA, recipientUserId: KID, itemId: skin.id, idempotencyKey: 'a' }),
      ),
    ).toBe('recipient_ineligible');
    ages.set(NOBODY, undefined);
    expect(
      await refusalOf(
        goods.gift({
          senderId: ANNA,
          recipientUserId: NOBODY,
          itemId: skin.id,
          idempotencyKey: 'b',
        }),
      ),
    ).toBe('recipient_ineligible');
    flagOff.add(BEN);
    expect(
      await refusalOf(
        goods.gift({ senderId: ANNA, recipientUserId: BEN, itemId: skin.id, idempotencyKey: 'c' }),
      ),
    ).toBe('recipient_ineligible');
    flagOff.clear();
    blocks.add([ANNA, BEN].toSorted().join(':'));
    expect(
      await refusalOf(
        goods.gift({ senderId: ANNA, recipientUserId: BEN, itemId: skin.id, idempotencyKey: 'd' }),
      ),
    ).toBe('recipient_ineligible');
    expect(
      await refusalOf(
        goods.gift({ senderId: ANNA, recipientUserId: ANNA, itemId: skin.id, idempotencyKey: 'e' }),
      ),
    ).toBe('self_gift');
    expect(await store.balanceOf(ANNA)).toBe(50);
  });

  it('rolls the spend back when the recipient already owns it', async () => {
    const skin = await item({ sku: 'gift_dup', priceCoins: 5 });
    await grant(BEN, 5);
    await buy(BEN, skin.id);
    await grant(ANNA, 5);
    expect(
      await refusalOf(
        goods.gift({ senderId: ANNA, recipientUserId: BEN, itemId: skin.id, idempotencyKey: 'x' }),
      ),
    ).toBe('already_owned');
    expect(await store.balanceOf(ANNA)).toBe(5);
    await assertInvariants(ANNA, BEN);
  });
});

describe('equipping — reflected in what the room reads', () => {
  it('equips owned and default items by slot, refuses the rest, and the room reads them at join', async () => {
    const theme = await item({ sku: 'room_theme', priceCoins: 10 });
    const skin = await item({
      sku: 'ember',
      kind: 'skin',
      priceCoins: 10,
      assets: { glow: '#ff3d5a' },
    });
    const fx = await item({
      sku: 'fx',
      kind: 'animation',
      priceCoins: 10,
      assets: { animation: 'confetti' },
    });
    const badge = await item({
      sku: 'founder',
      kind: 'badge',
      priceCoins: 10,
      assets: { glyph: '★' },
    });
    const emote = await item({
      sku: 'blaze',
      kind: 'emote',
      priceCoins: 10,
      assets: { glyph: '🔥' },
    });
    const unowned = await item({ sku: 'unowned', priceCoins: 10 });
    await grant(ANNA, 50);
    for (const owned of [theme, skin, fx, badge, emote]) await buy(ANNA, owned.id);

    expect(
      await refusalOf(goods.equip({ userId: ANNA, request: { arena_theme: unowned.id } })),
    ).toBe('not_owned');
    expect(await refusalOf(goods.equip({ userId: ANNA, request: { skin: theme.id } }))).toBe(
      'wrong_slot',
    );
    const view = await goods.equip({
      userId: ANNA,
      request: { arena_theme: theme.id, skin: skin.id, animation: fx.id, badge: badge.id },
    });
    expect(view.equipped).toEqual({
      arena_theme: theme.id,
      skin: skin.id,
      animation: fx.id,
      badge: badge.id,
    });

    const seats = await goods.cosmeticsOf([ANNA, BEN]);
    expect(seats.get(ANNA)).toEqual({
      arenaSkin: 'room_theme',
      skin: 'ember',
      victoryAnimation: 'confetti',
      badge: 'founder',
      emotes: ['blaze', ...DEFAULT_EMOTE_IDS].toSorted(),
    });
    expect(seats.get(BEN)).toEqual({
      ...DEFAULT_SEAT_COSMETICS,
      emotes: [...DEFAULT_EMOTE_IDS].toSorted(),
    });

    // `null` unequips; the default arena is everyone's.
    const defaultArena = (await store.itemBySku('default'))!;
    await goods.equip({ userId: ANNA, request: { skin: null, arena_theme: defaultArena.id } });
    expect((await goods.cosmeticsOf([ANNA])).get(ANNA)).toMatchObject({
      arenaSkin: 'default',
      skin: null,
    });

    // The flag off for a player: the room draws the defaults.
    flagOff.add(ANNA);
    expect((await goods.cosmeticsOf([ANNA])).get(ANNA)).toEqual(DEFAULT_SEAT_COSMETICS);
  });
});

describe('earning — participation, never a prize', () => {
  const result = (byForfeit = false, gameId = randomUUID()) => ({
    gameId,
    winnerId: ANNA,
    loserId: BEN,
    byForfeit,
  });

  it('earns nothing until an administrator sets the rules', async () => {
    expect(await goods.earnFromGame(result(), { now: NOW })).toEqual([]);
  });

  it('pays winner and loser alike, once per game, under the daily cap; a forfeit pays nobody', async () => {
    config.values.set('virtual_goods.earn_rules', { perGame: 10, dailyCap: 25 });
    const game = result();
    const first = await goods.earnFromGame(game, { now: NOW, roll: () => 0.99 });
    expect(first.map((outcome) => [outcome.userId, outcome.coins]).toSorted()).toEqual(
      [
        [ANNA, 10],
        [BEN, 10],
      ].toSorted(),
    );
    expect(await goods.earnFromGame(game, { now: NOW, roll: () => 0.99 })).toEqual([]);
    expect(await goods.earnFromGame(result(true), { now: NOW })).toEqual([]);
    await goods.earnFromGame(result(), { now: NOW, roll: () => 0.99 });
    await goods.earnFromGame(result(), { now: NOW, roll: () => 0.99 });
    expect(await store.balanceOf(ANNA)).toBe(25);
    // The next UTC day starts again.
    await goods.earnFromGame(result(), {
      now: new Date('2026-10-03T00:00:01.000Z'),
      roll: () => 0.99,
    });
    expect(await store.balanceOf(ANNA)).toBe(35);
    await assertInvariants(ANNA, BEN);
  });

  it('rolls the same drop for a redelivered result, so it cannot drop twice', async () => {
    config.values.set('virtual_goods.earn_rules', { perGame: 0, dailyCap: 0 });
    await item({ sku: 'drop_one', priceCoins: null, dropRate: 0.5 });
    await item({ sku: 'drop_two', priceCoins: null, dropRate: 0.5 });
    const game = result();
    await goods.earnFromGame(game, { now: NOW });
    await goods.earnFromGame(game, { now: NOW });
    await goods.earnFromGame(game, { now: NOW });
    // Every roll lands on one of the two; the redeliveries land on the same one.
    expect(await store.inventoryOf(ANNA)).toHaveLength(1);
    expect(await store.inventoryOf(BEN)).toHaveLength(1);
  });

  it('drops a free item by its rate, never twice, and skips an ineligible player', async () => {
    config.values.set('virtual_goods.earn_rules', { perGame: 0, dailyCap: 0 });
    const rare = await item({ sku: 'rare_drop', priceCoins: null, dropRate: 0.5 });
    ages.set(BEN, 17);
    const outcomes = await goods.earnFromGame(result(), { now: NOW, roll: () => 0.1 });
    expect(outcomes).toEqual([{ userId: ANNA, coins: 0, dropped: 'rare_drop' }]);
    expect(await store.inventoryOf(ANNA)).toEqual([
      expect.objectContaining({ itemId: rare.id, source: 'drop' }),
    ]);
    expect(await goods.earnFromGame(result(), { now: NOW, roll: () => 0.1 })).toEqual([
      { userId: ANNA, coins: 0, dropped: null },
    ]);
    expect(await store.ledgerOf(ANNA)).toEqual([]);
  });
});

describe('erasure', () => {
  it('deletes the inventory, equips and balance, detaches the ledger and the gifts sent', async () => {
    const skin = await item({ sku: 'erase_me', priceCoins: 5 });
    const present = await item({ sku: 'present', priceCoins: 5 });
    await grant(ANNA, 10);
    await buy(ANNA, skin.id);
    await goods.equip({ userId: ANNA, request: { arena_theme: skin.id } });
    await goods.gift({
      senderId: ANNA,
      recipientUserId: BEN,
      itemId: present.id,
      idempotencyKey: 'p',
    });

    const contributor = new EconomyDataRightsContributor(
      { register: () => undefined } as never,
      store,
    );
    const exported = await contributor.exportFor(ANNA);
    expect(exported).toMatchObject({
      coins: { balance: 0 },
      inventory: [expect.objectContaining({ itemId: skin.id })],
    });
    const outcome = await contributor.erase(ANNA);
    expect(outcome.removed).toEqual({
      user_cosmetic_equips: 1,
      user_inventory: 1,
      coin_balances: 1,
    });
    expect(outcome.retained).toEqual({ coin_ledger: 3, user_inventory_gifts_sent: 1 });
    expect(await store.ledgerOf(ANNA)).toEqual([]);
    expect(await store.inventoryOf(BEN)).toEqual([
      expect.objectContaining({ itemId: present.id, source: 'gift', giftedBy: null }),
    ]);
    const [counted] = (await dataSource.query(
      `SELECT count(*)::int AS detached FROM coin_ledger WHERE user_id IS NULL`,
    )) as { detached: number }[];
    expect(counted?.detached).toBe(3);
  });
});
