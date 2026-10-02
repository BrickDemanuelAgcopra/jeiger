/**
 * The virtual-goods economy's rows, read and written (P102a · `RPS-8`;
 * PDD §9.4; ADR-146).
 *
 * **Every coin write runs inside a transaction the service opens and under the
 * coin lock** — `pg_advisory_xact_lock(hashtextextended('coins:' || user, 0))`
 * — taken first, P68's wallet arrangement: the invariant (balance = Σ delta,
 * `balance_after` a running sum) reads across rows, and a row lock cannot
 * protect a row that does not exist yet.
 *
 * `manager.query` everywhere, parameterized; the `UPDATE … RETURNING` is
 * wrapped in a CTE so TypeORM hands back rows rather than `[rows, affected]`
 * (P50).
 */

import { Injectable } from '@nestjs/common';
import { InjectDataSource } from '@nestjs/typeorm';
import { DataSource, type EntityManager } from 'typeorm';
import type {
  CoinLedgerReason,
  EquipSlot,
  VirtualGood,
  VirtualGoodKind,
  VirtualGoodRarity,
  VirtualGoodSource,
} from '@jeiger/contracts';

export interface StoredCoinRow {
  readonly id: string;
  readonly userId: string | null;
  readonly reason: CoinLedgerReason;
  readonly delta: number;
  readonly balanceAfter: number;
  readonly reference: string | null;
  readonly idempotencyKey: string | null;
  readonly createdAt: Date;
}

export interface NewCoinRow {
  readonly userId: string;
  readonly reason: CoinLedgerReason;
  readonly delta: number;
  readonly balanceAfter: number;
  readonly reference: string | null;
  readonly idempotencyKey: string | null;
  readonly at: Date;
}

export interface InventoryRow {
  readonly itemId: string;
  readonly source: VirtualGoodSource;
  readonly giftedBy: string | null;
  readonly coinLedgerId: string | null;
  readonly acquiredAt: Date;
}

export interface EquipRow {
  readonly userId: string;
  readonly slot: EquipSlot;
  readonly itemId: string;
}

/** The fields an administrator writes; `id` and timestamps are the database's. */
export interface VirtualGoodWrite {
  readonly sku: string;
  readonly kind: VirtualGoodKind;
  readonly name: string;
  readonly description: string;
  readonly rarity: VirtualGoodRarity;
  readonly dropRate: number | null;
  readonly priceCoins: number | null;
  readonly defaultOwned: boolean;
  readonly active: boolean;
  readonly assets: Record<string, unknown>;
}

interface ItemRecord {
  id: string;
  sku: string;
  kind: VirtualGoodKind;
  name: string;
  description: string;
  rarity: VirtualGoodRarity;
  drop_rate: string | null;
  price_coins: number | null;
  default_owned: boolean;
  active: boolean;
  assets: Record<string, unknown>;
}

interface CoinRecord {
  id: string;
  user_id: string | null;
  reason: CoinLedgerReason;
  delta: number;
  balance_after: number;
  reference: string | null;
  idempotency_key: string | null;
  created_at: Date;
}

const ITEM_COLUMNS =
  'id, sku, kind, name, description, rarity, drop_rate::text AS drop_rate, price_coins, default_owned, active, assets';
/*
 * `id` is read as text (a `bigint` would lose precision in JavaScript), so every
 * ORDER BY names `coin_ledger.id`: a bare `id` binds to the text alias and sorts
 * "10" before "9" (found by the P102a mutation run).
 */
const COIN_COLUMNS =
  'id::text AS id, user_id, reason, delta, balance_after, reference, idempotency_key, created_at';

const toItem = (row: ItemRecord): VirtualGood => ({
  id: row.id,
  sku: row.sku,
  kind: row.kind,
  name: row.name,
  description: row.description,
  rarity: row.rarity,
  dropRate: row.drop_rate === null ? null : Number(row.drop_rate),
  priceCoins: row.price_coins,
  defaultOwned: row.default_owned,
  active: row.active,
  assets: row.assets,
});

const toCoinRow = (row: CoinRecord): StoredCoinRow => ({
  id: row.id,
  userId: row.user_id,
  reason: row.reason,
  delta: row.delta,
  balanceAfter: row.balance_after,
  reference: row.reference,
  idempotencyKey: row.idempotency_key,
  createdAt: row.created_at,
});

@Injectable()
export class VirtualGoodsStore {
  constructor(@InjectDataSource() private readonly dataSource: DataSource) {}

  transaction<T>(work: (manager: EntityManager) => Promise<T>): Promise<T> {
    return this.dataSource.transaction(work);
  }

  private run(manager?: EntityManager): EntityManager {
    return manager ?? this.dataSource.manager;
  }

  /** Serialise everything done to one account's coins and inventory. Held until the transaction ends. */
  async lock(manager: EntityManager, userId: string): Promise<void> {
    await manager.query(`SELECT pg_advisory_xact_lock(hashtextextended('coins:' || $1::text, 0))`, [
      userId,
    ]);
  }

  /* ----------------------------- catalogue ----------------------------- */

  async items(
    options: { readonly activeOnly?: boolean } = {},
    manager?: EntityManager,
  ): Promise<VirtualGood[]> {
    const rows = (await this.run(manager).query(
      `SELECT ${ITEM_COLUMNS} FROM virtual_goods
        WHERE ($1::boolean IS FALSE OR active)
        ORDER BY default_owned DESC, kind, sku`,
      [options.activeOnly === true],
    )) as ItemRecord[];
    return rows.map(toItem);
  }

  async itemById(id: string, manager?: EntityManager): Promise<VirtualGood | null> {
    const rows = (await this.run(manager).query(
      `SELECT ${ITEM_COLUMNS} FROM virtual_goods WHERE id = $1`,
      [id],
    )) as ItemRecord[];
    return rows[0] === undefined ? null : toItem(rows[0]);
  }

  async itemBySku(sku: string, manager?: EntityManager): Promise<VirtualGood | null> {
    const rows = (await this.run(manager).query(
      `SELECT ${ITEM_COLUMNS} FROM virtual_goods WHERE sku = $1`,
      [sku],
    )) as ItemRecord[];
    return rows[0] === undefined ? null : toItem(rows[0]);
  }

  async insertItem(manager: EntityManager, item: VirtualGoodWrite): Promise<VirtualGood> {
    const rows = (await manager.query(
      `INSERT INTO virtual_goods
         (sku, kind, name, description, rarity, drop_rate, price_coins, default_owned, active, assets)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10::jsonb)
       RETURNING ${ITEM_COLUMNS}`,
      [
        item.sku,
        item.kind,
        item.name,
        item.description,
        item.rarity,
        item.dropRate,
        item.priceCoins,
        item.defaultOwned,
        item.active,
        JSON.stringify(item.assets),
      ],
    )) as ItemRecord[];
    return toItem(rows[0]!);
  }

  async updateItem(
    manager: EntityManager,
    id: string,
    item: VirtualGoodWrite,
  ): Promise<VirtualGood> {
    const rows = (await manager.query(
      `WITH updated AS (
         UPDATE virtual_goods
            SET name = $2, description = $3, rarity = $4, drop_rate = $5, price_coins = $6,
                default_owned = $7, active = $8, assets = $9::jsonb, updated_at = now()
          WHERE id = $1
         RETURNING ${ITEM_COLUMNS}
       )
       SELECT * FROM updated`,
      [
        id,
        item.name,
        item.description,
        item.rarity,
        item.dropRate,
        item.priceCoins,
        item.defaultOwned,
        item.active,
        JSON.stringify(item.assets),
      ],
    )) as ItemRecord[];
    return toItem(rows[0]!);
  }

  /** Serialise catalogue writes, so two edits cannot together push the drop rates past one. */
  async lockCatalogue(manager: EntityManager): Promise<void> {
    await manager.query(
      `SELECT pg_advisory_xact_lock(hashtextextended('virtual_goods:catalogue', 0))`,
    );
  }

  /* ----------------------------- inventory ----------------------------- */

  async inventoryOf(userId: string, manager?: EntityManager): Promise<InventoryRow[]> {
    const rows = (await this.run(manager).query(
      `SELECT item_id, source, gifted_by, coin_ledger_id::text AS coin_ledger_id, acquired_at
         FROM user_inventory WHERE user_id = $1 ORDER BY acquired_at, item_id`,
      [userId],
    )) as {
      item_id: string;
      source: VirtualGoodSource;
      gifted_by: string | null;
      coin_ledger_id: string | null;
      acquired_at: Date;
    }[];
    return rows.map((row) => ({
      itemId: row.item_id,
      source: row.source,
      giftedBy: row.gifted_by,
      coinLedgerId: row.coin_ledger_id,
      acquiredAt: row.acquired_at,
    }));
  }

  async owns(manager: EntityManager, userId: string, itemId: string): Promise<boolean> {
    const rows = (await manager.query(
      `SELECT 1 FROM user_inventory WHERE user_id = $1 AND item_id = $2`,
      [userId, itemId],
    )) as unknown[];
    return rows.length > 0;
  }

  /** `false` when the account already owned it — `UNIQUE (user_id, item_id)` decides. */
  async addToInventory(
    manager: EntityManager,
    row: {
      readonly userId: string;
      readonly itemId: string;
      readonly source: VirtualGoodSource;
      readonly coinLedgerId: string | null;
      readonly giftedBy: string | null;
      readonly at: Date;
    },
  ): Promise<boolean> {
    const rows = (await manager.query(
      `INSERT INTO user_inventory (user_id, item_id, source, coin_ledger_id, gifted_by, acquired_at)
       VALUES ($1, $2, $3, $4, $5, $6)
       ON CONFLICT (user_id, item_id) DO NOTHING
       RETURNING id`,
      [row.userId, row.itemId, row.source, row.coinLedgerId, row.giftedBy, row.at],
    )) as unknown[];
    return rows.length > 0;
  }

  /* ------------------------------- equips ------------------------------ */

  async equipsOf(userIds: readonly string[], manager?: EntityManager): Promise<EquipRow[]> {
    if (userIds.length === 0) return [];
    const rows = (await this.run(manager).query(
      `SELECT user_id, slot, item_id FROM user_cosmetic_equips WHERE user_id = ANY($1::uuid[])`,
      [userIds],
    )) as { user_id: string; slot: EquipSlot; item_id: string }[];
    return rows.map((row) => ({ userId: row.user_id, slot: row.slot, itemId: row.item_id }));
  }

  /** Owned emote SKUs for each account (inventory rows of active and retired emotes alike). */
  async ownedEmotesOf(
    userIds: readonly string[],
    manager?: EntityManager,
  ): Promise<Map<string, string[]>> {
    const byUser = new Map<string, string[]>();
    if (userIds.length === 0) return byUser;
    const rows = (await this.run(manager).query(
      `SELECT i.user_id, g.sku
         FROM user_inventory i JOIN virtual_goods g ON g.id = i.item_id
        WHERE i.user_id = ANY($1::uuid[]) AND g.kind = 'emote'
        ORDER BY g.sku`,
      [userIds],
    )) as { user_id: string; sku: string }[];
    for (const row of rows) byUser.set(row.user_id, [...(byUser.get(row.user_id) ?? []), row.sku]);
    return byUser;
  }

  async setEquip(
    manager: EntityManager,
    userId: string,
    slot: EquipSlot,
    itemId: string,
    at: Date,
  ): Promise<void> {
    await manager.query(
      `INSERT INTO user_cosmetic_equips (user_id, slot, item_id, updated_at)
       VALUES ($1, $2, $3, $4)
       ON CONFLICT (user_id, slot) DO UPDATE SET item_id = EXCLUDED.item_id, updated_at = EXCLUDED.updated_at`,
      [userId, slot, itemId, at],
    );
  }

  async clearEquip(manager: EntityManager, userId: string, slot: EquipSlot): Promise<void> {
    await manager.query(`DELETE FROM user_cosmetic_equips WHERE user_id = $1 AND slot = $2`, [
      userId,
      slot,
    ]);
  }

  /* -------------------------------- coins ------------------------------ */

  async balanceOf(userId: string, manager?: EntityManager): Promise<number> {
    const rows = (await this.run(manager).query(
      `SELECT balance FROM coin_balances WHERE user_id = $1`,
      [userId],
    )) as { balance: number }[];
    return rows[0]?.balance ?? 0;
  }

  async coinRowByKey(
    manager: EntityManager,
    idempotencyKey: string,
  ): Promise<StoredCoinRow | null> {
    const rows = (await manager.query(
      `SELECT ${COIN_COLUMNS} FROM coin_ledger WHERE idempotency_key = $1`,
      [idempotencyKey],
    )) as CoinRecord[];
    return rows[0] === undefined ? null : toCoinRow(rows[0]);
  }

  /** The ledger row and the snapshot, written together. The caller holds the lock and checked the sign. */
  async appendCoins(manager: EntityManager, row: NewCoinRow): Promise<StoredCoinRow> {
    await manager.query(
      `INSERT INTO coin_balances (user_id, balance, updated_at) VALUES ($1, $2, $3)
       ON CONFLICT (user_id) DO UPDATE SET balance = EXCLUDED.balance, updated_at = EXCLUDED.updated_at`,
      [row.userId, row.balanceAfter, row.at],
    );
    const rows = (await manager.query(
      `INSERT INTO coin_ledger (user_id, reason, delta, balance_after, reference, idempotency_key, created_at)
       VALUES ($1, $2, $3, $4, $5, $6, $7)
       RETURNING ${COIN_COLUMNS}`,
      [
        row.userId,
        row.reason,
        row.delta,
        row.balanceAfter,
        row.reference,
        row.idempotencyKey,
        row.at,
      ],
    )) as CoinRecord[];
    return toCoinRow(rows[0]!);
  }

  /** Coins earned since `since` (the start of the caller's UTC day). */
  async earnedSince(manager: EntityManager, userId: string, since: Date): Promise<number> {
    const rows = (await manager.query(
      `SELECT COALESCE(SUM(delta), 0)::int AS total
         FROM coin_ledger WHERE user_id = $1 AND reason = 'earn' AND created_at >= $2`,
      [userId, since],
    )) as { total: number }[];
    return rows[0]?.total ?? 0;
  }

  /** Newest first; `before` is a ledger id from the previous page. */
  async ledgerPage(userId: string, before: string | null, limit: number): Promise<StoredCoinRow[]> {
    const rows = (await this.dataSource.query(
      `SELECT ${COIN_COLUMNS} FROM coin_ledger
        WHERE user_id = $1 AND ($2::bigint IS NULL OR id < $2::bigint)
        ORDER BY coin_ledger.id DESC LIMIT $3`,
      [userId, before, limit],
    )) as CoinRecord[];
    return rows.map(toCoinRow);
  }

  /** Every row for the account, oldest first — the invariant check and the export. */
  async ledgerOf(userId: string, manager?: EntityManager): Promise<StoredCoinRow[]> {
    const rows = (await this.run(manager).query(
      `SELECT ${COIN_COLUMNS} FROM coin_ledger WHERE user_id = $1 ORDER BY coin_ledger.id`,
      [userId],
    )) as CoinRecord[];
    return rows.map(toCoinRow);
  }

  /* ----------------------------- data rights --------------------------- */

  /**
   * `AUTH-6`: the inventory, the equips and the balance go; the ledger rows
   * stay with `user_id` detached — the one UPDATE the append-only trigger
   * allows. A gift the person *sent* keeps its row in the recipient's
   * inventory with `gifted_by` cleared.
   */
  async eraseFor(userId: string): Promise<Record<string, number>> {
    return this.dataSource.transaction(async (manager) => {
      await this.lock(manager, userId);
      const count = async (sql: string): Promise<number> =>
        (
          (await manager.query(
            `WITH gone AS (${sql} RETURNING 1) SELECT count(*)::int AS n FROM gone`,
            [userId],
          )) as { n: number }[]
        )[0]?.n ?? 0;
      const equips = await count(`DELETE FROM user_cosmetic_equips WHERE user_id = $1`);
      const inventory = await count(`DELETE FROM user_inventory WHERE user_id = $1`);
      // A sent gift stays the recipient's, still a `gift`, its sender detached.
      const gifts = await count(`UPDATE user_inventory SET gifted_by = NULL WHERE gifted_by = $1`);
      const balances = await count(`DELETE FROM coin_balances WHERE user_id = $1`);
      const ledger = await count(`UPDATE coin_ledger SET user_id = NULL WHERE user_id = $1`);
      return {
        user_cosmetic_equips: equips,
        user_inventory: inventory,
        user_inventory_gifts_detached: gifts,
        coin_balances: balances,
        coin_ledger_detached: ledger,
      };
    });
  }
}
