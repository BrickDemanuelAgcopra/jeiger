/**
 * `GET /me/billing/invoices` — `PLAN-3`'s "purchase history" (`TASK-033`).
 *
 * Three properties, and none of them is "it returns a list":
 *
 *  - **It reads the caller's own rows and takes no id.** There is no parameter
 *    to point somewhere else, which is what makes the route safe without a
 *    permission on it.
 *  - **`pdfUrl` is signed and short-lived**, and `null` before the archiver has
 *    fetched the document — a fact worth showing rather than a dead link.
 *  - **An unarchived invoice costs no storage call**, so a page of fresh
 *    invoices does not sign a URL per row for keys that do not exist.
 */

import { describe, expect, it } from 'vitest';

import { MeBillingController } from '../../../src/modules/commerce/billing/me-billing.controller.js';
import type { BillingService } from '../../../src/modules/commerce/billing/billing.service.js';
import type { InvoiceStore } from '../../../src/modules/commerce/invoices/invoice.store.js';
import type { InvoiceRow } from '../../../src/modules/commerce/entities/commerce-ops.entity.js';
import type { StorageService } from '../../../src/infra/storage/storage.service.js';
import type { Principal } from '../../../src/modules/identity/identity.types.js';

const USER = '11111111-1111-4111-8111-111111111111';
const OTHER = '22222222-2222-4222-8222-222222222222';

function invoiceRow(overrides: Partial<InvoiceRow> = {}): InvoiceRow {
  return {
    id: 'invoice-1',
    userId: USER,
    stripeInvoiceId: 'in_1',
    number: 'JG-0001',
    status: 'paid',
    amountDue: '1200',
    amountPaid: '1200',
    taxAmount: '200',
    creditAmount: '0',
    currency: 'GBP',
    periodStart: new Date('2026-01-01T00:00:00.000Z'),
    periodEnd: new Date('2026-02-01T00:00:00.000Z'),
    pdfObjectKey: null,
    createdAt: new Date('2026-01-01T00:00:00.000Z'),
    ...overrides,
  } as unknown as InvoiceRow;
}

function build(rows: InvoiceRow[]): {
  controller: MeBillingController;
  askedFor: string[];
  signed: { bucket: string; key: string; ttl: number }[];
} {
  const askedFor: string[] = [];
  const signed: { bucket: string; key: string; ttl: number }[] = [];

  const invoices = {
    listFor: async (userId: string) => {
      askedFor.push(userId);
      return rows.filter((row) => row.userId === userId);
    },
  } as unknown as InvoiceStore;

  const storage = {
    signedGetUrl: async (bucket: string, key: string, ttl: number) => {
      signed.push({ bucket, key, ttl });
      return `https://storage.test/${key}?sig=abc`;
    },
  } as unknown as StorageService;

  return {
    controller: new MeBillingController({} as BillingService, invoices, storage),
    askedFor,
    signed,
  };
}

const principal = { id: USER } as Principal;

describe('GET /me/billing/invoices', () => {
  it('asks only for the caller’s own rows', async () => {
    const { controller, askedFor } = build([invoiceRow(), invoiceRow({ userId: OTHER })]);

    const { items } = await controller.invoiceHistory(principal);

    expect(askedFor).toEqual([USER]);
    expect(items).toHaveLength(1);
  });

  it('answers empty for an account that has never paid for anything', async () => {
    const { controller } = build([]);
    await expect(controller.invoiceHistory(principal)).resolves.toEqual({ items: [] });
  });

  it('signs the archived PDF from the private bucket, briefly', async () => {
    const { controller, signed } = build([invoiceRow({ pdfObjectKey: 'invoices/in_1.pdf' })]);

    const { items } = await controller.invoiceHistory(principal);

    expect(signed).toEqual([{ bucket: 'private', key: 'invoices/in_1.pdf', ttl: 300 }]);
    expect(items[0]?.pdfUrl).toContain('invoices/in_1.pdf');
  });

  it('reports null rather than a dead link before the archiver has run', async () => {
    const { controller, signed } = build([invoiceRow({ pdfObjectKey: null })]);

    const { items } = await controller.invoiceHistory(principal);

    expect(items[0]?.pdfUrl).toBeNull();
    expect(signed).toEqual([]);
  });

  it('carries the tax and credit amounts feature map §28 asks for', async () => {
    const { controller } = build([invoiceRow()]);

    const { items } = await controller.invoiceHistory(principal);

    expect(items[0]).toMatchObject({ taxAmount: 200, creditAmount: 0, currency: 'GBP' });
  });
});
