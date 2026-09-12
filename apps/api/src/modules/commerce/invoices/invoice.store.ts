/**
 * The only code that reads or writes `invoices`.
 */

import { Injectable } from '@nestjs/common';
import { InjectDataSource, InjectRepository } from '@nestjs/typeorm';
import { DataSource, IsNull, Repository, type EntityManager } from 'typeorm';
import type { CurrencyCode, Invoice, InvoiceStatus } from '@jeiger/contracts';

import { InvoiceRow } from '../entities/commerce-ops.entity.js';
import { minorUnits } from '../entities/transaction.entity.js';

@Injectable()
export class InvoiceStore {
  constructor(
    @InjectRepository(InvoiceRow) private readonly rows: Repository<InvoiceRow>,
    @InjectDataSource() private readonly dataSource: DataSource,
  ) {}

  /**
   * Record an invoice Stripe reported, or update the one already recorded.
   *
   * Upsert on the provider id, because an invoice arrives several times over
   * its life — `finalized`, `paid`, sometimes `voided` — and out of order,
   * since webhooks are not ordered. `pdf_object_key` is deliberately **not** in
   * the update list: it is the worker's column, and an `invoice.updated`
   * arriving after the archive would otherwise null it.
   */
  async upsert(input: {
    readonly userId: string | null;
    readonly stripeInvoiceId: string;
    readonly number: string | null;
    readonly status: InvoiceStatus;
    readonly amountDue: number;
    readonly amountPaid: number;
    readonly taxAmount: number;
    readonly creditAmount: number;
    readonly currency: CurrencyCode;
    readonly periodStart: Date | null;
    readonly periodEnd: Date | null;
  }): Promise<void> {
    await this.rows
      .createQueryBuilder()
      .insert()
      .into(InvoiceRow)
      .values({
        ...input,
        amountDue: String(input.amountDue),
        amountPaid: String(input.amountPaid),
        taxAmount: String(input.taxAmount),
        creditAmount: String(input.creditAmount),
      })
      .orUpdate(
        [
          'number',
          'status',
          'amount_due',
          'amount_paid',
          'tax_amount',
          'credit_amount',
          'period_start',
          'period_end',
        ],
        ['stripe_invoice_id'],
      )
      .execute();
  }

  findByStripeId(stripeInvoiceId: string): Promise<InvoiceRow | null> {
    return this.rows.findOne({ where: { stripeInvoiceId } });
  }

  findById(id: string): Promise<InvoiceRow | null> {
    return this.rows.findOne({ where: { id } });
  }

  listFor(userId: string, limit = 100): Promise<InvoiceRow[]> {
    return this.rows.find({ where: { userId }, order: { createdAt: 'DESC' }, take: limit });
  }

  list(limit = 200): Promise<InvoiceRow[]> {
    return this.rows.find({ order: { createdAt: 'DESC' }, take: limit });
  }

  /** What the archiver sweeps: paid invoices with nothing stored yet. */
  unarchived(limit: number): Promise<InvoiceRow[]> {
    return this.rows.find({
      where: { pdfObjectKey: IsNull(), status: 'paid' },
      order: { createdAt: 'ASC' },
      take: limit,
    });
  }

  async setPdfObjectKey(id: string, key: string): Promise<void> {
    await this.rows.update({ id }, { pdfObjectKey: key });
  }

  /**
   * `AUTH-6`.
   *
   * An invoice is **not deleted** — it is a tax record with a statutory
   * retention (`billing.invoice_pdf_retention_days`), and the lawful basis for
   * keeping it is a legal obligation rather than consent. What erasure does is
   * detach it from the person: `user_id` is nulled, so the document survives an
   * audit and the account is no longer findable through it. See
   * `CommerceDataRightsContributor`, which says the same about `transactions`.
   */
  async detachFrom(userId: string, manager?: EntityManager): Promise<number> {
    const scope = manager ?? this.dataSource.manager;
    const result = await scope
      .getRepository(InvoiceRow)
      .createQueryBuilder()
      .update(InvoiceRow)
      .set({ userId: () => 'NULL' })
      .where('user_id = :userId', { userId })
      .execute();
    return result.affected ?? 0;
  }

  /** Feature map §28's "taxes" and "credits" totals over a window. */
  async totals(from: Date, to: Date): Promise<{ tax: number; credit: number; count: number }> {
    const row = (await this.rows
      .createQueryBuilder('i')
      .select('COALESCE(SUM(i.tax_amount), 0)::bigint', 'tax')
      .addSelect('COALESCE(SUM(i.credit_amount), 0)::bigint', 'credit')
      .addSelect('COUNT(*)::int', 'count')
      .where('i.created_at >= :from AND i.created_at < :to', { from, to })
      .andWhere("i.status = 'paid'")
      .getRawOne()) as { tax: string; credit: string; count: number } | undefined;

    return {
      tax: minorUnits(row?.tax ?? '0') ?? 0,
      credit: minorUnits(row?.credit ?? '0') ?? 0,
      count: row?.count ?? 0,
    };
  }
}

/** The row as `@jeiger/contracts` states it. */
export function toInvoice(row: InvoiceRow): Invoice {
  return {
    id: row.id,
    userId: row.userId,
    stripeInvoiceId: row.stripeInvoiceId,
    number: row.number,
    status: row.status,
    amountDue: minorUnits(row.amountDue) ?? 0,
    amountPaid: minorUnits(row.amountPaid) ?? 0,
    taxAmount: minorUnits(row.taxAmount) ?? 0,
    creditAmount: minorUnits(row.creditAmount) ?? 0,
    currency: row.currency,
    periodStart: row.periodStart?.toISOString() ?? null,
    periodEnd: row.periodEnd?.toISOString() ?? null,
    pdfObjectKey: row.pdfObjectKey,
    createdAt: row.createdAt.toISOString(),
  };
}
