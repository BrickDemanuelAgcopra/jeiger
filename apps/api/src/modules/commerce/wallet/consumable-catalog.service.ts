/**
 * The consumables catalogue — feature map §28's "Consumables catalog, package
 * manager, pricing, expiration" (P68 · `PAY-2`; ADR-076 §5).
 *
 * **Both tables ship empty.** What a pack holds and what it costs are
 * commercial decisions — PRD §12 q33's argument for `entitlements` and
 * `coupons` — so nothing is sold until an administrator writes a SKU, prices
 * it and switches it on. A SKU is created **inactive**: selling it is a second
 * decision, taken once it has a price.
 *
 * **A SKU's kind and quantity never change.** They are what somebody bought;
 * a pack whose contents changed is a new code, for the reason a coupon's
 * terms are (`AdminCouponsController`). What may change is whether it is on
 * sale, how long new purchases last (never an existing lot's expiry — that was
 * fixed when it was bought) and the store product ids P78 maps.
 *
 * Every mutation is audited in its own transaction (`AuditService.record`).
 */

import { Injectable } from '@nestjs/common';
import { InjectDataSource } from '@nestjs/typeorm';
import { DataSource, type EntityManager } from 'typeorm';
import {
  ConsumableBoostSchema,
  type BillingStore,
  priceFor,
  type ConsumableBoost,
  type AdminCreateConsumableSku,
  type AdminUpdateConsumableSku,
  type ConsumableSku,
  type ConsumableSkuPrice,
  type ConsumableStoreProducts,
  type PricedConsumableSku,
} from '@jeiger/contracts';

import { AuditService } from '../../config/audit.service.js';

export const CONSUMABLE_AUDIT_ENTITY_TYPE = 'consumable_sku';
export const CONSUMABLE_AUDIT_ACTIONS = {
  create: 'consumable_sku.create',
  update: 'consumable_sku.update',
  setPrices: 'consumable_sku.set_prices',
} as const;

export class ConsumableCatalogError extends Error {
  constructor(
    readonly reason: 'code_taken' | 'not_found' | 'product_taken',
    message: string,
  ) {
    super(message);
    this.name = 'ConsumableCatalogError';
  }
}

interface SkuRecord {
  id: string;
  code: string;
  kind: ConsumableSku['kind'];
  quantity: number;
  expiry_days: number | null;
  active: boolean;
  store_products: ConsumableStoreProducts;
  /** TASK-092g · a Spotlight pack's own terms; frozen by trigger once written. */
  boost_json: unknown;
  created_at: Date;
  updated_at: Date;
}

interface PriceRecord {
  sku_id: string;
  country: string | null;
  currency: string;
  amount: string;
}

const SKU_COLUMNS =
  'id, code, kind, quantity, expiry_days, active, store_products, boost_json, created_at, updated_at';

@Injectable()
export class ConsumableCatalogService {
  constructor(
    @InjectDataSource() private readonly dataSource: DataSource,
    private readonly audit: AuditService,
  ) {}

  async list(): Promise<ConsumableSku[]> {
    const skus = await this.dataSource.query<SkuRecord[]>(
      `SELECT ${SKU_COLUMNS} FROM consumable_skus ORDER BY kind, quantity, code`,
    );
    const prices = await this.pricesOf(skus.map((sku) => sku.id));
    return skus.map((sku) => toSku(sku, prices.get(sku.id) ?? []));
  }

  async get(id: string, manager?: EntityManager): Promise<ConsumableSku> {
    const rows = await (manager ?? this.dataSource).query<SkuRecord[]>(
      `SELECT ${SKU_COLUMNS} FROM consumable_skus WHERE id = $1`,
      [id],
    );
    const row = rows[0];
    if (row === undefined) throw notFound();
    const prices = await this.pricesOf([row.id], manager);
    return toSku(row, prices.get(row.id) ?? []);
  }

  /** An active SKU by code, or `null` — what the purchase route sells. */
  async activeByCode(code: string): Promise<ConsumableSku | null> {
    const rows = await this.dataSource.query<SkuRecord[]>(
      `SELECT ${SKU_COLUMNS} FROM consumable_skus WHERE code = $1 AND active`,
      [code],
    );
    const row = rows[0];
    if (row === undefined) return null;
    const prices = await this.pricesOf([row.id]);
    return toSku(row, prices.get(row.id) ?? []);
  }

  /**
   * P78 · the SKU a store product id is mapped to, active or not: the store has
   * already sold it, so a pack taken off sale since is still credited
   * (`PLAN_PRICING.planForStoreProduct` makes the same choice for plans).
   */
  async byStoreProduct(store: BillingStore, productId: string): Promise<ConsumableSku | null> {
    const rows = await this.dataSource.query<SkuRecord[]>(
      `SELECT ${SKU_COLUMNS} FROM consumable_skus
        WHERE store_products @> $1::jsonb
        ORDER BY created_at, id
        LIMIT 1`,
      [JSON.stringify({ [store]: productId })],
    );
    const row = rows[0];
    if (row === undefined) return null;
    const prices = await this.pricesOf([row.id]);
    return toSku(row, prices.get(row.id) ?? []);
  }

  /** P78 · every active SKU sold at `store` — the phone's pack list. */
  async storePacks(store: BillingStore): Promise<ConsumableSku[]> {
    return (await this.list()).filter(
      (sku) => sku.active && typeof sku.storeProducts[store] === 'string',
    );
  }

  /** Every active SKU that has a price for `country`, priced for it. */
  async pricedFor(country: string | undefined): Promise<PricedConsumableSku[]> {
    const items: PricedConsumableSku[] = [];
    for (const sku of (await this.list()).filter((entry) => entry.active)) {
      const price = priceFor(sku.prices, country);
      if (price !== null) items.push(priced(sku, price));
    }
    return items;
  }

  async create(input: AdminCreateConsumableSku, actorId: string): Promise<ConsumableSku> {
    await this.assertNotACoinPack(input.storeProducts);
    return this.dataSource.transaction(async (manager) => {
      const rows = await manager.query<SkuRecord[]>(
        `INSERT INTO consumable_skus (code, kind, quantity, expiry_days, store_products, boost_json)
         VALUES ($1, $2, $3, $4, $5::jsonb, $6::jsonb)
         ON CONFLICT (code) DO NOTHING
         RETURNING ${SKU_COLUMNS}`,
        [
          input.code,
          input.kind,
          input.quantity,
          input.expiryDays,
          JSON.stringify(input.storeProducts),
          input.boost === null ? null : JSON.stringify(input.boost),
        ],
      );
      const created = rows[0];
      if (created === undefined) {
        throw new ConsumableCatalogError('code_taken', `A SKU with code ${input.code} exists.`);
      }
      await this.audit.record(
        {
          actorId,
          action: CONSUMABLE_AUDIT_ACTIONS.create,
          entityType: CONSUMABLE_AUDIT_ENTITY_TYPE,
          entityId: created.id,
          before: null,
          after: {
            code: created.code,
            kind: created.kind,
            quantity: created.quantity,
            expiryDays: created.expiry_days,
          },
        },
        manager,
      );
      return toSku(created, []);
    });
  }

  async update(
    id: string,
    input: AdminUpdateConsumableSku,
    actorId: string,
  ): Promise<ConsumableSku> {
    if (input.storeProducts !== undefined) await this.assertNotACoinPack(input.storeProducts);
    return this.dataSource.transaction(async (manager) => {
      const before = await this.lockSku(manager, id);
      const rows = await manager.query<SkuRecord[]>(
        `WITH changed AS (
           UPDATE consumable_skus
              SET active = COALESCE($2, active),
                  expiry_days = CASE WHEN $3::boolean THEN $4::integer ELSE expiry_days END,
                  store_products = COALESCE($5::jsonb, store_products),
                  updated_at = now()
            WHERE id = $1
            RETURNING ${SKU_COLUMNS}
         )
         SELECT * FROM changed`,
        [
          id,
          input.active ?? null,
          input.expiryDays !== undefined,
          input.expiryDays ?? null,
          input.storeProducts === undefined ? null : JSON.stringify(input.storeProducts),
        ],
      );
      const after = rows[0];
      if (after === undefined) throw notFound();
      await this.audit.record(
        {
          actorId,
          action: CONSUMABLE_AUDIT_ACTIONS.update,
          entityType: CONSUMABLE_AUDIT_ENTITY_TYPE,
          entityId: id,
          before: {
            active: before.active,
            expiryDays: before.expiry_days,
            storeProducts: before.store_products,
          },
          after: {
            active: after.active,
            expiryDays: after.expiry_days,
            storeProducts: after.store_products,
          },
        },
        manager,
      );
      return this.get(id, manager);
    });
  }

  /** Replace the whole regional price list. */
  async setPrices(
    id: string,
    prices: readonly ConsumableSkuPrice[],
    actorId: string,
  ): Promise<ConsumableSku> {
    return this.dataSource.transaction(async (manager) => {
      await this.lockSku(manager, id);
      const before = (await this.pricesOf([id], manager)).get(id) ?? [];
      await manager.query(`DELETE FROM consumable_sku_prices WHERE sku_id = $1`, [id]);
      if (prices.length > 0) {
        await manager.query(
          `INSERT INTO consumable_sku_prices (sku_id, country, currency, amount)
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
          action: CONSUMABLE_AUDIT_ACTIONS.setPrices,
          entityType: CONSUMABLE_AUDIT_ENTITY_TYPE,
          entityId: id,
          before: { prices: before },
          after: { prices },
        },
        manager,
      );
      return this.get(id, manager);
    });
  }

  /* ---------------------------------------------------------------- private */

  /**
   * P102b · a store product a coin pack maps is that pack's: the store decider
   * reads coin packs first, so a SKU mapped to the same product would never be
   * credited. (The coin-pack catalogue asks the same of this one.)
   */
  private async assertNotACoinPack(products: ConsumableStoreProducts): Promise<void> {
    const mapped = Object.entries(products).filter(
      (entry): entry is [string, string] => typeof entry[1] === 'string',
    );
    const hits = await Promise.all(
      mapped.map(async ([store, productId]) => {
        const rows = await this.dataSource.query<unknown[]>(
          `SELECT 1 FROM coin_packs WHERE store_products ->> $1 = $2`,
          [store, productId],
        );
        return rows.length > 0 ? `${store} product ${productId}` : null;
      }),
    );
    const clash = hits.find((hit) => hit !== null);
    if (clash !== undefined && clash !== null) {
      throw new ConsumableCatalogError(
        'product_taken',
        `The ${clash} is already sold as a coin pack.`,
      );
    }
  }

  private async lockSku(manager: EntityManager, id: string): Promise<SkuRecord> {
    const rows = await manager.query<SkuRecord[]>(
      `SELECT ${SKU_COLUMNS} FROM consumable_skus WHERE id = $1 FOR UPDATE`,
      [id],
    );
    const row = rows[0];
    if (row === undefined) throw notFound();
    return row;
  }

  private async pricesOf(
    skuIds: readonly string[],
    manager?: EntityManager,
  ): Promise<Map<string, ConsumableSkuPrice[]>> {
    const byId = new Map<string, ConsumableSkuPrice[]>();
    if (skuIds.length === 0) return byId;
    const rows = await (manager ?? this.dataSource).query<PriceRecord[]>(
      `SELECT sku_id, country, currency, amount::text AS amount FROM consumable_sku_prices
        WHERE sku_id = ANY($1::uuid[]) ORDER BY country NULLS FIRST`,
      [[...skuIds]],
    );
    for (const row of rows) {
      const list = byId.get(row.sku_id) ?? [];
      list.push({ country: row.country, currency: row.currency, amount: Number(row.amount) });
      byId.set(row.sku_id, list);
    }
    return byId;
  }
}

export function priced(sku: ConsumableSku, price: ConsumableSkuPrice): PricedConsumableSku {
  return {
    code: sku.code,
    kind: sku.kind,
    quantity: sku.quantity,
    expiryDays: sku.expiryDays,
    boost: sku.boost,
    currency: price.currency,
    amount: price.amount,
  };
}

function toSku(row: SkuRecord, prices: readonly ConsumableSkuPrice[]): ConsumableSku {
  return {
    id: row.id,
    code: row.code,
    kind: row.kind,
    quantity: row.quantity,
    expiryDays: row.expiry_days,
    boost: boostOf(row.boost_json),
    active: row.active,
    storeProducts: row.store_products,
    prices: [...prices],
    createdAt: row.created_at.toISOString(),
    updatedAt: row.updated_at.toISOString(),
  };
}

/**
 * A stored boost, parsed. The CHECK already refuses a malformed one, so a row
 * that fails here is one somebody wrote around it — read as "no terms of its
 * own", the region's, which is how every SKU read before TASK-092g.
 */
export function boostOf(raw: unknown): ConsumableBoost | null {
  if (raw === null || raw === undefined) return null;
  const parsed = ConsumableBoostSchema.safeParse(raw);
  return parsed.success ? parsed.data : null;
}

function notFound(): ConsumableCatalogError {
  return new ConsumableCatalogError('not_found', 'There is no such SKU.');
}
