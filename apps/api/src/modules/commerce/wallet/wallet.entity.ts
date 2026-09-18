/**
 * The consumables wallet's five tables (P68 · `PAY-2`; ADR-076). See
 * `1789004300000-CreateWallet.ts` for the CHECKs and the append-only trigger.
 *
 * The entities exist for the registry and the repository reads. Every write to
 * a lot, a balance or the ledger is a raw statement in `WalletStore`, because
 * each one runs under the wallet's advisory lock and needs `RETURNING` or an
 * `ON CONFLICT` a repository call cannot express.
 */

import { Column, Entity, PrimaryColumn, PrimaryGeneratedColumn } from 'typeorm';
import type {
  ConsumableKind,
  ConsumableStoreProducts,
  WalletLedgerReason,
  WalletLotSource,
} from '@jeiger/contracts';

@Entity({ name: 'consumable_skus' })
export class ConsumableSkuRow {
  @PrimaryGeneratedColumn('uuid')
  id!: string;

  @Column({ type: 'text', unique: true })
  code!: string;

  @Column({ type: 'text' })
  kind!: ConsumableKind;

  @Column({ type: 'integer' })
  quantity!: number;

  @Column({ name: 'expiry_days', type: 'integer', nullable: true })
  expiryDays!: number | null;

  @Column({ type: 'boolean', default: false })
  active!: boolean;

  @Column({ name: 'store_products', type: 'jsonb', default: {} })
  storeProducts!: ConsumableStoreProducts;

  @Column({ name: 'created_at', type: 'timestamptz' })
  createdAt!: Date;

  @Column({ name: 'updated_at', type: 'timestamptz' })
  updatedAt!: Date;
}

@Entity({ name: 'consumable_sku_prices' })
export class ConsumableSkuPriceRow {
  @PrimaryGeneratedColumn('uuid')
  id!: string;

  @Column({ name: 'sku_id', type: 'uuid' })
  skuId!: string;

  /** `NULL` is the global price; `(sku_id, country)` is unique with `NULLS NOT DISTINCT`. */
  @Column({ type: 'char', length: 2, nullable: true })
  country!: string | null;

  @Column({ type: 'char', length: 3 })
  currency!: string;

  /** Minor units. `bigint` arrives as a string from `pg`; the store converts. */
  @Column({ type: 'bigint' })
  amount!: string;
}

@Entity({ name: 'wallet_balances' })
export class WalletBalanceRow {
  @PrimaryColumn({ name: 'user_id', type: 'uuid' })
  userId!: string;

  @PrimaryColumn({ type: 'text' })
  kind!: ConsumableKind;

  @Column({ type: 'integer' })
  balance!: number;

  @Column({ name: 'updated_at', type: 'timestamptz' })
  updatedAt!: Date;
}

@Entity({ name: 'wallet_lots' })
export class WalletLotRow {
  @PrimaryGeneratedColumn('uuid')
  id!: string;

  @Column({ name: 'user_id', type: 'uuid', nullable: true })
  userId!: string | null;

  @Column({ type: 'text' })
  kind!: ConsumableKind;

  @Column({ type: 'text' })
  source!: WalletLotSource;

  @Column({ type: 'integer' })
  quantity!: number;

  @Column({ type: 'integer' })
  remaining!: number;

  @Column({ name: 'expires_at', type: 'timestamptz', nullable: true })
  expiresAt!: Date | null;

  @Column({ name: 'grant_key', type: 'text', nullable: true })
  grantKey!: string | null;

  @Column({ name: 'transaction_id', type: 'uuid', nullable: true })
  transactionId!: string | null;

  @Column({ name: 'sku_id', type: 'uuid', nullable: true })
  skuId!: string | null;

  @Column({ name: 'created_at', type: 'timestamptz' })
  createdAt!: Date;
}

@Entity({ name: 'wallet_ledger' })
export class WalletLedgerRowEntity {
  /** `bigint` identity — a string from `pg`. */
  @PrimaryColumn({ type: 'bigint' })
  id!: string;

  @Column({ name: 'user_id', type: 'uuid', nullable: true })
  userId!: string | null;

  @Column({ type: 'text' })
  kind!: ConsumableKind;

  @Column({ name: 'lot_id', type: 'uuid' })
  lotId!: string;

  @Column({ type: 'text' })
  reason!: WalletLedgerReason;

  @Column({ type: 'integer' })
  delta!: number;

  @Column({ name: 'balance_after', type: 'integer' })
  balanceAfter!: number;

  @Column({ type: 'text', nullable: true })
  reference!: string | null;

  @Column({ name: 'idempotency_key', type: 'text', nullable: true })
  idempotencyKey!: string | null;

  @Column({ name: 'created_at', type: 'timestamptz' })
  createdAt!: Date;
}

export const WALLET_ENTITIES = [
  ConsumableSkuRow,
  ConsumableSkuPriceRow,
  WalletBalanceRow,
  WalletLotRow,
  WalletLedgerRowEntity,
] as const;
