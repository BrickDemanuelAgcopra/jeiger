/**
 * The only code that reads or writes `transactions`.
 *
 * **Nothing here ever calls `repository.save()` on a loaded row.** TypeORM's
 * `save` re-sends every column, and the `transactions_no_money_edit` trigger
 * refuses an UPDATE that touches a money column — *including* one that sets it
 * to the value it already had, because the trigger compares `NEW` to `OLD` and
 * a full-row UPDATE genuinely does write them. Every update here names the
 * columns it changes. That is the trigger doing its job: it makes the
 * append-only rule impossible to break by accident rather than merely
 * documented.
 *
 * The insert path is `INSERT … ON CONFLICT DO NOTHING` on the provider
 * reference, then a read — the shape `CaseStore` arrived at in P25 after
 * learning that catching a unique violation *inside* a transaction aborts the
 * transaction and takes the enclosing work down with it.
 */

import { Injectable } from '@nestjs/common';
import { InjectDataSource, InjectRepository } from '@nestjs/typeorm';
import { DataSource, Repository, type EntityManager } from 'typeorm';
import type { LedgerEntryInput, Transaction, TransactionStatus } from '@jeiger/contracts';

import { TransactionRow, minorUnits } from '../entities/transaction.entity.js';

@Injectable()
export class LedgerStore {
  constructor(
    @InjectRepository(TransactionRow) private readonly rows: Repository<TransactionRow>,
    @InjectDataSource() private readonly dataSource: DataSource,
  ) {}

  /**
   * Insert a movement, or return the one already recorded under its provider
   * reference.
   *
   * `ON CONFLICT … DO NOTHING` rather than a read-then-insert: two webhook
   * deliveries racing each other both pass a read and both insert, and the
   * loser's exception would abort whatever transaction it was in. Here the
   * loser's insert is a no-op that waits for the winner and then reads it.
   */
  async insert(entry: LedgerEntryInput, manager?: EntityManager): Promise<Transaction> {
    const repository = (manager ?? this.dataSource.manager).getRepository(TransactionRow);

    const inserted = await repository
      .createQueryBuilder()
      .insert()
      .into(TransactionRow)
      .values({
        type: entry.type,
        payerId: entry.payerId ?? null,
        payeeId: entry.payeeId ?? null,
        eventId: entry.eventId ?? null,
        giftId: entry.giftId ?? null,
        amount: String(entry.amount),
        feeAmount: String(entry.feeAmount),
        taxAmount: String(entry.taxAmount),
        refundedAmount: '0',
        currency: entry.currency,
        stream: entry.stream ?? null,
        surface: entry.surface,
        region: entry.region ?? null,
        planId: entry.planId ?? null,
        provider: entry.provider,
        providerRef: entry.providerRef ?? null,
        status: entry.status,
        parentTransactionId: entry.parentTransactionId ?? null,
        feeScheduleId: entry.feeScheduleId ?? null,
        partnerId: entry.partnerId ?? null,
        brandId: entry.brandId ?? null,
        metadata: { ...entry.metadata },
      })
      .orIgnore('ON CONSTRAINT transactions_provider_ref_unique')
      .returning('*')
      .execute();

    const row = inserted.raw[0] as Record<string, unknown> | undefined;
    if (row !== undefined) return toContract(await this.reload(repository, String(row['id'])));

    // The insert was ignored, so a row already exists for this reference.
    const existing =
      entry.providerRef === null || entry.providerRef === undefined
        ? null
        : await repository.findOne({
            where: { provider: entry.provider, providerRef: entry.providerRef },
          });

    if (existing === null) {
      throw new Error(
        'The ledger insert was ignored but no existing row was found; this should be impossible.',
      );
    }
    return toContract(existing);
  }

  async findById(id: string, manager?: EntityManager): Promise<Transaction | null> {
    const repository = (manager ?? this.dataSource.manager).getRepository(TransactionRow);
    const found = await repository.findOne({ where: { id } });
    return found === null ? null : toContract(found);
  }

  /**
   * A row's `metadata`, which the contract shape leaves out. Commerce-internal:
   * P68's purchase fulfilment reads the terms it recorded at checkout (kind,
   * quantity, expiry) from here rather than from a webhook payload or a SKU
   * that may have been edited since.
   */
  async metadataOf(id: string): Promise<Readonly<Record<string, string>> | null> {
    const found = await this.dataSource.manager
      .getRepository(TransactionRow)
      .findOne({ where: { id }, select: { id: true, metadata: true } });
    return found === null ? null : found.metadata;
  }

  /**
   * P78 · store purchases whose charged price differed from the catalogue's —
   * the parity read model. The comparison was made and written into the row's
   * metadata when the purchase was recorded, so this reads it back rather than
   * re-pricing history against today's catalogue.
   */
  async storeParityMismatches(
    limit: number,
  ): Promise<{ transaction: Transaction; metadata: Readonly<Record<string, string>> }[]> {
    const found = await this.rows
      .createQueryBuilder('t')
      .where("t.provider IN ('apple', 'google')")
      .andWhere("t.metadata ->> 'price_parity' = 'mismatch'")
      .orderBy('t.created_at', 'DESC')
      .take(limit)
      .getMany();
    return found.map((row) => ({ transaction: toContract(row), metadata: row.metadata }));
  }

  /** Locks the parent, so two concurrent reversals serialise rather than both passing. */
  async findForUpdate(id: string, manager: EntityManager): Promise<Transaction | null> {
    const found = await manager.findOne(TransactionRow, {
      where: { id },
      lock: { mode: 'pessimistic_write' },
    });
    return found === null ? null : toContract(found);
  }

  async findByProviderRef(
    provider: LedgerEntryInput['provider'],
    ref: string,
  ): Promise<Transaction | null> {
    const found = await this.rows.findOne({ where: { provider, providerRef: ref } });
    return found === null ? null : toContract(found);
  }

  /** Every live reversal of one charge. Excludes the ones that moved no money. */
  async reversalsOf(parentId: string, manager?: EntityManager): Promise<Transaction[]> {
    const repository = (manager ?? this.dataSource.manager).getRepository(TransactionRow);
    const found = await repository
      .createQueryBuilder('t')
      .where('t.parent_transaction_id = :parentId', { parentId })
      .getMany();
    return found.map(toContract);
  }

  /**
   * Move a row's status, and optionally attach the provider reference the
   * charge only acquires once the provider has answered.
   *
   * A narrowed UPDATE, not a `save` — see the file header.
   */
  async setStatus(
    id: string,
    status: TransactionStatus,
    options: { readonly providerRef?: string | undefined; readonly manager?: EntityManager } = {},
  ): Promise<void> {
    const repository = (options.manager ?? this.dataSource.manager).getRepository(TransactionRow);
    await repository.update(
      { id },
      {
        status,
        ...(options.providerRef === undefined ? {} : { providerRef: options.providerRef }),
      },
    );
  }

  /** The parent's refunded total and the status that follows from it. */
  async setRefunded(
    id: string,
    refundedAmount: number,
    status: TransactionStatus,
    manager: EntityManager,
  ): Promise<void> {
    await manager
      .getRepository(TransactionRow)
      .update({ id }, { refundedAmount: String(refundedAmount), status });
  }

  private async reload(
    repository: Repository<TransactionRow>,
    id: string,
  ): Promise<TransactionRow> {
    const row = await repository.findOne({ where: { id } });
    if (row === null) throw new Error(`Transaction ${id} vanished between insert and read.`);
    return row;
  }
}

/** The row as `@jeiger/contracts` states it — `bigint` columns narrowed to numbers. */
export function toContract(row: TransactionRow): Transaction {
  return {
    id: row.id,
    type: row.type,
    payerId: row.payerId,
    payeeId: row.payeeId,
    eventId: row.eventId,
    giftId: row.giftId,
    amount: minorUnits(row.amount) ?? 0,
    feeAmount: minorUnits(row.feeAmount) ?? 0,
    taxAmount: minorUnits(row.taxAmount) ?? 0,
    refundedAmount: minorUnits(row.refundedAmount) ?? 0,
    currency: row.currency,
    stream: row.stream,
    surface: row.surface,
    region: row.region,
    planId: row.planId,
    provider: row.provider,
    providerRef: row.providerRef,
    status: row.status,
    parentTransactionId: row.parentTransactionId,
    feeScheduleId: row.feeScheduleId,
    partnerId: row.partnerId,
    brandId: row.brandId,
    createdAt: row.createdAt.toISOString(),
    updatedAt: row.updatedAt.toISOString(),
  };
}
