/**
 * `ConsumableCatalogService` (P68 · `PAY-2`; P78 store products; TASK-092g
 * boosts): the pack catalogue and its regional prices.
 *
 * Over an in-memory stand-in for the two tables, answering each statement the
 * service sends. What is asserted is the service's own logic — prices grouped
 * by pack, the buyer's country then the global row, a store's pack list, the
 * audit written in the transaction, a taken code and an unknown pack refused —
 * while the SQL itself runs against PostgreSQL in
 * `test/integration/wallet.integration.test.ts`.
 */

import { describe, expect, it } from 'vitest';

import {
  CONSUMABLE_AUDIT_ACTIONS,
  ConsumableCatalogError,
  ConsumableCatalogService,
  boostOf,
  priced,
} from '../../../src/modules/commerce/wallet/consumable-catalog.service.js';
import { ADMIN } from './support/commerce-fakes.js';

const AT = new Date('2026-09-01T00:00:00.000Z');

interface SkuRecord {
  id: string;
  code: string;
  kind: string;
  quantity: number;
  expiry_days: number | null;
  active: boolean;
  store_products: Record<string, string>;
  boost_json: unknown;
  created_at: Date;
  updated_at: Date;
}

class Tables {
  readonly skus: SkuRecord[] = [];
  readonly prices: { sku_id: string; country: string | null; currency: string; amount: string }[] =
    [];
  readonly statements: { sql: string; params: unknown[] }[] = [];
  readonly audits: { action: string; entityId: string; before: unknown; after: unknown }[] = [];

  sku(overrides: Partial<SkuRecord> & { id: string; code: string }): this {
    this.skus.push({
      kind: 'superswipe',
      quantity: 5,
      expiry_days: 30,
      active: true,
      store_products: {},
      boost_json: null,
      created_at: AT,
      updated_at: AT,
      ...overrides,
    });
    return this;
  }

  price(skuId: string, country: string | null, amount: number, currency = 'GBP'): this {
    this.prices.push({ sku_id: skuId, country, currency, amount: String(amount) });
    return this;
  }

  async query(sql: string, params: unknown[] = []): Promise<unknown[]> {
    this.statements.push({ sql, params });
    const text = sql.replace(/\s+/gu, ' ').trim();
    if (text.startsWith('SELECT sku_id')) {
      const ids = params[0] as string[];
      return this.prices
        .filter((row) => ids.includes(row.sku_id))
        .toSorted((a, b) => (a.country === null ? -1 : b.country === null ? 1 : 0));
    }
    if (text.includes('FROM consumable_skus ORDER BY')) return [...this.skus];
    // P102b · no coin pack maps any product here.
    if (text.includes('FROM coin_packs')) return [];
    if (text.includes('WHERE code = $1 AND active')) {
      return this.skus.filter((sku) => sku.code === params[0] && sku.active);
    }
    if (text.includes('store_products @>')) {
      const wanted = JSON.parse(params[0] as string) as Record<string, string>;
      return this.skus.filter((sku) =>
        Object.entries(wanted).every(([store, product]) => sku.store_products[store] === product),
      );
    }
    if (text.includes('FROM consumable_skus WHERE id = $1')) {
      return this.skus.filter((sku) => sku.id === params[0]);
    }
    if (text.startsWith('INSERT INTO consumable_skus')) {
      if (this.skus.some((sku) => sku.code === params[0])) return [];
      const created: SkuRecord = {
        id: `sku-${this.skus.length + 1}`,
        code: params[0] as string,
        kind: params[1] as string,
        quantity: params[2] as number,
        expiry_days: params[3] as number | null,
        active: false,
        store_products: JSON.parse(params[4] as string) as Record<string, string>,
        boost_json: params[5] === null ? null : JSON.parse(params[5] as string),
        created_at: AT,
        updated_at: AT,
      };
      this.skus.push(created);
      return [created];
    }
    if (text.startsWith('WITH changed AS')) {
      // A new row object, as PostgreSQL's would be: the lock's read must not change under it.
      const index = this.skus.findIndex((row) => row.id === params[0]);
      const current = this.skus[index];
      if (current === undefined) return [];
      const sku: SkuRecord = {
        ...current,
        ...(params[1] === null ? {} : { active: params[1] as boolean }),
        ...(params[2] === true ? { expiry_days: params[3] as number | null } : {}),
        ...(params[4] === null
          ? {}
          : { store_products: JSON.parse(params[4] as string) as Record<string, string> }),
      };
      this.skus[index] = sku;
      return [{ ...sku }];
    }
    if (text.startsWith('DELETE FROM consumable_sku_prices')) {
      for (let index = this.prices.length - 1; index >= 0; index -= 1) {
        if (this.prices[index]?.sku_id === params[0]) this.prices.splice(index, 1);
      }
      return [];
    }
    if (text.startsWith('INSERT INTO consumable_sku_prices')) {
      const [id, countries, currencies, amounts] = params as [
        string,
        (string | null)[],
        string[],
        number[],
      ];
      countries.forEach((country, index) =>
        this.price(id, country, amounts[index] as number, currencies[index] as string),
      );
      return [];
    }
    throw new Error(`unexpected SQL: ${text}`);
  }
}

function build(tables = new Tables(), options: { lostUpdate?: boolean } = {}) {
  const dataSource = {
    query: (sql: string, params?: unknown[]) => tables.query(sql, params),
    transaction: async <T>(work: (manager: unknown) => Promise<T>): Promise<T> =>
      work({
        query: async (sql: string, params?: unknown[]) => {
          if (options.lostUpdate === true && sql.includes('WITH changed AS')) return [];
          return tables.query(sql, params);
        },
      }),
  };
  const audit = {
    record: async (input: {
      action: string;
      entityId: string;
      before: unknown;
      after: unknown;
    }) => {
      tables.audits.push(input);
    },
  };
  return { service: new ConsumableCatalogService(dataSource as never, audit as never), tables };
}

describe('reading the catalogue', () => {
  it('lists every pack with its own prices, global row first', async () => {
    const tables = new Tables()
      .sku({ id: 'a', code: 'superswipe_5' })
      .sku({ id: 'b', code: 'spotlight_1', kind: 'spotlight', active: false })
      .price('a', 'GB', 399)
      .price('a', null, 499);
    const { service } = build(tables);

    const skus = await service.list();

    expect(skus.map((sku) => [sku.code, sku.prices.map((price) => price.country)])).toEqual([
      ['superswipe_5', [null, 'GB']],
      ['spotlight_1', []],
    ]);
    expect(skus[0]).toMatchObject({
      id: 'a',
      expiryDays: 30,
      boost: null,
      active: true,
      createdAt: AT.toISOString(),
    });
  });

  it('asks for no prices when there are no packs', async () => {
    const { service, tables } = build();

    expect(await service.list()).toEqual([]);
    expect(tables.statements).toHaveLength(1);
  });

  it('gets one pack by id, and refuses an unknown one', async () => {
    const { service } = build(
      new Tables().sku({ id: 'a', code: 'superswipe_5' }).price('a', null, 499),
    );

    expect((await service.get('a')).prices).toEqual([
      { country: null, currency: 'GBP', amount: 499 },
    ]);
    await expect(service.get('missing')).rejects.toMatchObject({ reason: 'not_found' });
  });

  it('sells only an active pack by code', async () => {
    const { service } = build(
      new Tables().sku({ id: 'a', code: 'on' }).sku({ id: 'b', code: 'off', active: false }),
    );

    expect((await service.activeByCode('on'))?.id).toBe('a');
    expect(await service.activeByCode('off')).toBeNull();
    expect(await service.activeByCode('none')).toBeNull();
  });

  it('finds a pack by a store’s product id, on sale or not', async () => {
    const { service } = build(
      new Tables().sku({
        id: 'a',
        code: 'pack',
        active: false,
        store_products: { apple: 'app.pack', google: 'play_pack' },
      }),
    );

    expect((await service.byStoreProduct('google', 'play_pack'))?.id).toBe('a');
    expect(await service.byStoreProduct('apple', 'play_pack')).toBeNull();
  });

  it('lists a store’s packs: active, and mapped at that store', async () => {
    const { service } = build(
      new Tables()
        .sku({ id: 'a', code: 'both', store_products: { apple: 'x', google: 'y' } })
        .sku({ id: 'b', code: 'apple_only', store_products: { apple: 'z' } })
        .sku({ id: 'c', code: 'off', active: false, store_products: { google: 'w' } }),
    );

    expect((await service.storePacks('google')).map((sku) => sku.code)).toEqual(['both']);
    expect((await service.storePacks('apple')).map((sku) => sku.code)).toEqual([
      'both',
      'apple_only',
    ]);
  });

  it('prices each active pack for a country, falling back to the global row, and drops the rest', async () => {
    const { service } = build(
      new Tables()
        .sku({ id: 'a', code: 'local', boost_json: { minutes: 30, multiplier: 2 } })
        .sku({ id: 'b', code: 'global' })
        .sku({ id: 'c', code: 'nowhere' })
        .sku({ id: 'd', code: 'off', active: false })
        .price('a', 'GB', 399)
        .price('a', null, 499)
        .price('b', null, 199)
        .price('c', 'US', 99)
        .price('d', null, 1),
    );

    expect(await service.pricedFor('GB')).toEqual([
      {
        code: 'local',
        kind: 'superswipe',
        quantity: 5,
        expiryDays: 30,
        boost: { minutes: 30, multiplier: 2 },
        currency: 'GBP',
        amount: 399,
      },
      expect.objectContaining({ code: 'global', amount: 199 }),
    ]);
    expect((await service.pricedFor(undefined)).map((item) => item.code)).toEqual([
      'local',
      'global',
    ]);
  });
});

describe('writing the catalogue', () => {
  it('creates a pack off sale and audits it; a taken code is refused', async () => {
    const { service, tables } = build();
    const input = {
      code: 'spotlight_1',
      kind: 'spotlight' as const,
      quantity: 1,
      expiryDays: null,
      storeProducts: { apple: 'spot' },
      boost: { minutes: 60, multiplier: 3 },
    };

    const created = await service.create(input, ADMIN);

    expect(created).toMatchObject({
      code: 'spotlight_1',
      active: false,
      prices: [],
      boost: { minutes: 60, multiplier: 3 },
    });
    expect(tables.audits[0]).toMatchObject({
      action: CONSUMABLE_AUDIT_ACTIONS.create,
      entityId: created.id,
      before: null,
      after: { code: 'spotlight_1', kind: 'spotlight', quantity: 1, expiryDays: null },
    });

    const refusal = service.create({ ...input, boost: null }, ADMIN);
    await expect(refusal).rejects.toBeInstanceOf(ConsumableCatalogError);
    await expect(refusal).rejects.toMatchObject({ reason: 'code_taken' });
  });

  it('updates only what was sent and audits before and after', async () => {
    const { service, tables } = build(
      new Tables().sku({ id: 'a', code: 'pack', active: false, store_products: { apple: 'x' } }),
    );

    const onSale = await service.update('a', { active: true }, ADMIN);
    expect(onSale).toMatchObject({ active: true, expiryDays: 30, storeProducts: { apple: 'x' } });
    await service.update('a', { expiryDays: null, storeProducts: { google: 'y' } }, ADMIN);

    expect(tables.skus[0]).toMatchObject({ expiry_days: null, store_products: { google: 'y' } });
    expect(tables.audits.map((entry) => entry.before)).toEqual([
      { active: false, expiryDays: 30, storeProducts: { apple: 'x' } },
      { active: true, expiryDays: 30, storeProducts: { apple: 'x' } },
    ]);
  });

  it('refuses to update or price an unknown pack', async () => {
    const { service } = build();

    await expect(service.update('missing', { active: true }, ADMIN)).rejects.toMatchObject({
      reason: 'not_found',
    });
    await expect(service.setPrices('missing', [], ADMIN)).rejects.toMatchObject({
      reason: 'not_found',
    });
  });

  it('refuses an update whose row disappeared under the lock', async () => {
    const { service } = build(new Tables().sku({ id: 'a', code: 'pack' }), { lostUpdate: true });

    await expect(service.update('a', { active: false }, ADMIN)).rejects.toMatchObject({
      reason: 'not_found',
    });
  });

  it('replaces the whole price list, and an empty list clears it', async () => {
    const { service, tables } = build(
      new Tables().sku({ id: 'a', code: 'pack' }).price('a', 'GB', 1),
    );

    const repriced = await service.setPrices(
      'a',
      [
        { country: null, currency: 'USD', amount: 499 },
        { country: 'DE', currency: 'EUR', amount: 449 },
      ],
      ADMIN,
    );
    expect(repriced.prices).toEqual([
      { country: null, currency: 'USD', amount: 499 },
      { country: 'DE', currency: 'EUR', amount: 449 },
    ]);
    expect(tables.audits[0]).toMatchObject({
      action: CONSUMABLE_AUDIT_ACTIONS.setPrices,
      before: { prices: [{ country: 'GB', currency: 'GBP', amount: 1 }] },
    });

    const cleared = await service.setPrices('a', [], ADMIN);
    expect(cleared.prices).toEqual([]);
    expect(tables.audits[1]).toMatchObject({ before: { prices: repriced.prices } });
    expect(
      tables.statements.filter((statement) =>
        statement.sql.includes('INSERT INTO consumable_sku_prices'),
      ),
    ).toHaveLength(1);
  });
});

describe('boostOf and priced', () => {
  it('reads a stored boost, and anything malformed as the region’s terms', () => {
    expect(boostOf(null)).toBeNull();
    expect(boostOf(undefined)).toBeNull();
    expect(boostOf({ minutes: 30, multiplier: 1 })).toBeNull();
    expect(boostOf({ minutes: 30, multiplier: 2 })).toEqual({ minutes: 30, multiplier: 2 });
  });

  it('prices a pack with the row it was quoted', () => {
    expect(
      priced(
        {
          id: 'a',
          code: 'c',
          kind: 'superswipe',
          quantity: 1,
          expiryDays: null,
          boost: null,
          active: true,
          storeProducts: {},
          prices: [],
          createdAt: AT.toISOString(),
          updatedAt: AT.toISOString(),
        },
        { country: 'GB', currency: 'GBP', amount: 99 },
      ),
    ).toEqual({
      code: 'c',
      kind: 'superswipe',
      quantity: 1,
      expiryDays: null,
      boost: null,
      currency: 'GBP',
      amount: 99,
    });
  });
});
