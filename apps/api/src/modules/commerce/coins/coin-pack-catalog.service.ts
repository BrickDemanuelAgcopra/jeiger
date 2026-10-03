/**
 * The coin-pack catalogue (P102b · `RPS-8`, `MON-1`; feature map §13 "coin
 * wallet", §40 Monetization ▸ Virtual Goods; ADR-147).
 *
 * P68's consumables catalogue, for coins: **both tables ship empty**, a pack
 * is created **inactive**, and its code and coins are what was sold and never
 * change. Two things are added:
 *
 * - **the guard** (`coinPackViolations`): a code that names money or chance is
 *   refused at the write, as an item's is (`422 compliance`);
 * - **one product, one thing**: a store product id a consumable SKU or a plan
 *   already maps is refused (`product_taken`), and the consumables catalogue
 *   refuses one a pack maps — so the store decider never has to choose.
 *
 * Every mutation is audited in its own transaction (`AuditService.record`).
 */

import { Inject, Injectable } from '@nestjs/common';
import { InjectDataSource } from '@nestjs/typeorm';
import { DataSource, type EntityManager } from 'typeorm';
import {
  BILLING_STORES,
  coinPackViolations,
  priceFor,
  type AdminCreateCoinPack,
  type AdminUpdateCoinPack,
  type BillingStore,
  type CoinPack,
  type CoinPackPrice,
  type CoinPackSales,
  type CoinPackStoreProducts,
  type CoinPackViolation,
  type CoinStorePackList,
  type PricedCoinPack,
} from '@jeiger/contracts';

import { AuditService } from '../../config/audit.service.js';
import {
  PLAN_PRICING,
  type PlanPricingPort,
} from '../../entitlement/subscriptions/plan-pricing.port.js';

export const COIN_PACK_AUDIT_ENTITY_TYPE = 'coin_pack';
export const COIN_PACK_AUDIT_ACTIONS = {
  create: 'coin_pack.create',
  update: 'coin_pack.update',
  setPrices: 'coin_pack.set_prices',
} as const;

export class CoinPackCatalogError extends Error {
  constructor(
    readonly reason: 'code_taken' | 'not_found' | 'product_taken' | 'compliance',
    message: string,
    readonly violations: readonly CoinPackViolation[] = [],
  ) {
    super(message);
    this.name = 'CoinPackCatalogError';
  }
}

interface PackRecord {
  id: string;
  code: string;
  coins: number;
  active: boolean;
  store_products: CoinPackStoreProducts;
  created_at: Date;
  updated_at: Date;
}

interface PriceRecord {
  pack_id: string;
  country: string | null;
  currency: string;
  amount: string;
}

interface SalesRecord {
  pack_id: string;
  purchases: number;
  credited: number;
  coins_credited: number;
  coins_revoked: number;
  coins_unrecovered: number;
}

const PACK_COLUMNS = 'id, code, coins, active, store_products, created_at, updated_at';

@Injectable()
export class CoinPackCatalogService {
  constructor(
    @InjectDataSource() private readonly dataSource: DataSource,
    private readonly audit: AuditService,
    @Inject(PLAN_PRICING) private readonly plans: PlanPricingPort,
  ) {}

  async list(): Promise<CoinPack[]> {
    const packs = await this.dataSource.query<PackRecord[]>(
      `SELECT ${PACK_COLUMNS} FROM coin_packs ORDER BY coins, code`,
    );
    const prices = await this.pricesOf(packs.map((pack) => pack.id));
    return packs.map((pack) => toPack(pack, prices.get(pack.id) ?? []));
  }

  async get(id: string, manager?: EntityManager): Promise<CoinPack> {
    const rows = await (manager ?? this.dataSource).query<PackRecord[]>(
      `SELECT ${PACK_COLUMNS} FROM coin_packs WHERE id = $1`,
      [id],
    );
    const row = rows[0];
    if (row === undefined) throw notFound();
    const prices = await this.pricesOf([row.id], manager);
    return toPack(row, prices.get(row.id) ?? []);
  }

  /**
   * What each pack has sold and what reversals did to it — the console's
   * unrecovered figure (P102d, q1020). Totals per pack; a pack nobody bought
   * is absent. Never a buyer: `user_id` is not read.
   */
  async sales(): Promise<CoinPackSales[]> {
    const rows = await this.dataSource.query<SalesRecord[]>(
      `SELECT pack_id,
              count(*)::int                                                AS purchases,
              count(*) FILTER (WHERE credited_at IS NOT NULL)::int         AS credited,
              coalesce(sum(coins) FILTER (WHERE credited_at IS NOT NULL), 0)::int AS coins_credited,
              coalesce(sum(revoked_coins), 0)::int                         AS coins_revoked,
              coalesce(sum(unrecovered_coins), 0)::int                     AS coins_unrecovered
         FROM coin_pack_purchases
        GROUP BY pack_id
        ORDER BY pack_id`,
    );
    return rows.map((row) => ({
      packId: row.pack_id,
      purchases: row.purchases,
      credited: row.credited,
      coinsCredited: row.coins_credited,
      coinsRevoked: row.coins_revoked,
      coinsUnrecovered: row.coins_unrecovered,
    }));
  }

  /** An active pack by code, or `null` — what the web purchase sells. */
  async activeByCode(code: string): Promise<CoinPack | null> {
    const rows = await this.dataSource.query<PackRecord[]>(
      `SELECT ${PACK_COLUMNS} FROM coin_packs WHERE code = $1 AND active`,
      [code],
    );
    const row = rows[0];
    if (row === undefined) return null;
    const prices = await this.pricesOf([row.id]);
    return toPack(row, prices.get(row.id) ?? []);
  }

  /**
   * The pack a store product id maps to, active or not: the store has already
   * sold it, so a pack taken off sale since is still credited (the P78 rule).
   */
  async byStoreProduct(store: BillingStore, productId: string): Promise<CoinPack | null> {
    const rows = await this.dataSource.query<PackRecord[]>(
      `SELECT ${PACK_COLUMNS} FROM coin_packs WHERE store_products ->> $1 = $2`,
      [store, productId],
    );
    const row = rows[0];
    if (row === undefined) return null;
    const prices = await this.pricesOf([row.id]);
    return toPack(row, prices.get(row.id) ?? []);
  }

  /** Every active pack sold at `store` — the phone's list (no prices: the store's own). */
  async storePacks(store: BillingStore): Promise<CoinStorePackList['items']> {
    return (await this.list())
      .filter((pack) => pack.active && typeof pack.storeProducts[store] === 'string')
      .map((pack) => ({
        pack: pack.code,
        coins: pack.coins,
        productId: pack.storeProducts[store] as string,
      }));
  }

  /** Every active pack that has a price for `country`, priced for it. */
  async pricedFor(country: string | undefined): Promise<PricedCoinPack[]> {
    const items: PricedCoinPack[] = [];
    for (const pack of (await this.list()).filter((entry) => entry.active)) {
      const price = priceFor(pack.prices, country);
      if (price !== null) items.push(pricedPack(pack, price));
    }
    return items;
  }

  async create(input: AdminCreateCoinPack, actorId: string): Promise<CoinPack> {
    const violations = coinPackViolations(input);
    if (violations.length > 0) {
      throw new CoinPackCatalogError(
        'compliance',
        'A coin pack may not name money or chance.',
        violations,
      );
    }
    await this.assertProductsFree(input.storeProducts, null);
    return this.dataSource.transaction(async (manager) => {
      const rows = await manager.query<PackRecord[]>(
        `INSERT INTO coin_packs (code, coins, store_products)
         VALUES ($1, $2, $3::jsonb)
         ON CONFLICT (code) DO NOTHING
         RETURNING ${PACK_COLUMNS}`,
        [input.code, input.coins, JSON.stringify(input.storeProducts)],
      );
      const created = rows[0];
      if (created === undefined) {
        throw new CoinPackCatalogError('code_taken', `A coin pack with code ${input.code} exists.`);
      }
      await this.audit.record(
        {
          actorId,
          action: COIN_PACK_AUDIT_ACTIONS.create,
          entityType: COIN_PACK_AUDIT_ENTITY_TYPE,
          entityId: created.id,
          before: null,
          after: {
            code: created.code,
            coins: created.coins,
            storeProducts: created.store_products,
          },
        },
        manager,
      );
      return toPack(created, []);
    });
  }

  async update(id: string, input: AdminUpdateCoinPack, actorId: string): Promise<CoinPack> {
    if (input.storeProducts !== undefined) await this.assertProductsFree(input.storeProducts, id);
    return this.dataSource.transaction(async (manager) => {
      const before = await this.lockPack(manager, id);
      const rows = await manager.query<PackRecord[]>(
        `WITH changed AS (
           UPDATE coin_packs
              SET active = COALESCE($2, active),
                  store_products = COALESCE($3::jsonb, store_products),
                  updated_at = now()
            WHERE id = $1
            RETURNING ${PACK_COLUMNS}
         )
         SELECT * FROM changed`,
        [
          id,
          input.active ?? null,
          input.storeProducts === undefined ? null : JSON.stringify(input.storeProducts),
        ],
      );
      const after = rows[0];
      if (after === undefined) throw notFound();
      await this.audit.record(
        {
          actorId,
          action: COIN_PACK_AUDIT_ACTIONS.update,
          entityType: COIN_PACK_AUDIT_ENTITY_TYPE,
          entityId: id,
          before: { active: before.active, storeProducts: before.store_products },
          after: { active: after.active, storeProducts: after.store_products },
        },
        manager,
      );
      return this.get(id, manager);
    });
  }

  /** Replace the whole regional price list. */
  async setPrices(
    id: string,
    prices: readonly CoinPackPrice[],
    actorId: string,
  ): Promise<CoinPack> {
    return this.dataSource.transaction(async (manager) => {
      await this.lockPack(manager, id);
      const before = (await this.pricesOf([id], manager)).get(id) ?? [];
      await manager.query(`DELETE FROM coin_pack_prices WHERE pack_id = $1`, [id]);
      if (prices.length > 0) {
        await manager.query(
          `INSERT INTO coin_pack_prices (pack_id, country, currency, amount)
           SELECT $1, country, currency, amount
             FROM unnest($2::text[], $3::text[], $4::bigint[]) AS p(country, currency, amount)`,
          [
            id,
            prices.map((price) => price.country),
            prices.map((price) => price.currency),
            prices.map((price) => price.amount),
          ],
        );
      }
      await this.audit.record(
        {
          actorId,
          action: COIN_PACK_AUDIT_ACTIONS.setPrices,
          entityType: COIN_PACK_AUDIT_ENTITY_TYPE,
          entityId: id,
          before: { prices: before },
          after: { prices },
        },
        manager,
      );
      return this.get(id, manager);
    });
  }

  /** Whether any pack maps this store product — the consumables catalogue asks before it maps one. */
  async mapsStoreProduct(
    store: BillingStore,
    productId: string,
    manager?: EntityManager,
  ): Promise<boolean> {
    const rows = await (manager ?? this.dataSource).query<unknown[]>(
      `SELECT 1 FROM coin_packs WHERE store_products ->> $1 = $2`,
      [store, productId],
    );
    return rows.length > 0;
  }

  /* ---------------------------------------------------------------- private */

  /**
   * A store product a consumable SKU, a plan or another pack already maps is
   * refused: one purchase must mean one thing. (Another pack is also the
   * unique index's answer; asking first gives the console a reason.)
   */
  private async assertProductsFree(
    products: CoinPackStoreProducts,
    ownId: string | null,
  ): Promise<void> {
    const taken = await Promise.all(
      BILLING_STORES.flatMap((store) => {
        const productId = products[store];
        if (productId === undefined) return [];
        return [
          Promise.all([
            this.dataSource.query<{ id: string }[]>(
              `SELECT id FROM coin_packs WHERE store_products ->> $1 = $2`,
              [store, productId],
            ),
            this.dataSource.query<unknown[]>(
              `SELECT 1 FROM consumable_skus WHERE store_products ->> $1 = $2`,
              [store, productId],
            ),
            this.plans.planForStoreProduct(store, productId),
          ]).then(([packs, skus, plan]) =>
            packs.some((pack) => pack.id !== ownId) || skus.length > 0 || plan !== null
              ? `${store} product ${productId}`
              : null,
          ),
        ];
      }),
    );
    const clash = taken.find((entry) => entry !== null);
    if (clash !== undefined && clash !== null) {
      throw new CoinPackCatalogError(
        'product_taken',
        `The ${clash} is already sold as something else.`,
      );
    }
  }

  private async lockPack(manager: EntityManager, id: string): Promise<PackRecord> {
    const rows = await manager.query<PackRecord[]>(
      `SELECT ${PACK_COLUMNS} FROM coin_packs WHERE id = $1 FOR UPDATE`,
      [id],
    );
    const row = rows[0];
    if (row === undefined) throw notFound();
    return row;
  }

  private async pricesOf(
    packIds: readonly string[],
    manager?: EntityManager,
  ): Promise<Map<string, CoinPackPrice[]>> {
    const byId = new Map<string, CoinPackPrice[]>();
    if (packIds.length === 0) return byId;
    const rows = await (manager ?? this.dataSource).query<PriceRecord[]>(
      `SELECT pack_id, country, currency, amount::text AS amount FROM coin_pack_prices
        WHERE pack_id = ANY($1::uuid[]) ORDER BY country NULLS FIRST`,
      [[...packIds]],
    );
    for (const row of rows) {
      const list = byId.get(row.pack_id) ?? [];
      list.push({ country: row.country, currency: row.currency, amount: Number(row.amount) });
      byId.set(row.pack_id, list);
    }
    return byId;
  }
}

export function pricedPack(pack: CoinPack, price: CoinPackPrice): PricedCoinPack {
  return { code: pack.code, coins: pack.coins, currency: price.currency, amount: price.amount };
}

function toPack(row: PackRecord, prices: readonly CoinPackPrice[]): CoinPack {
  return {
    id: row.id,
    code: row.code,
    coins: row.coins,
    active: row.active,
    storeProducts: row.store_products,
    prices: [...prices],
    createdAt: row.created_at.toISOString(),
    updatedAt: row.updated_at.toISOString(),
  };
}

function notFound(): CoinPackCatalogError {
  return new CoinPackCatalogError('not_found', 'There is no such coin pack.');
}
