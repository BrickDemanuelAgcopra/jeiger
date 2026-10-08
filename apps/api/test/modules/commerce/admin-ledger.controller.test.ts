/**
 * `AdminLedgerController` (P77 · TASK-077b): Money ▸ Refunds, ▸ Payouts and
 * ▸ Disputes read through it, and the admin console parses each answer with
 * `.strict()` contracts schemas — so the answer is checked against them here,
 * with the filters the query asked for and the charge's type beside a dispute.
 */

import { describe, expect, it } from 'vitest';
import { AdminDisputeListSchema, AdminTransactionListSchema } from '@jeiger/contracts';

import { AdminLedgerController } from '../../../src/modules/commerce/finance/admin-ledger.controller.js';
import type { DisputeRow } from '../../../src/modules/commerce/entities/commerce-ops.entity.js';
import type { TransactionRow } from '../../../src/modules/commerce/entities/transaction.entity.js';

const AT = new Date('2026-09-19T10:00:00.000Z');
const EVENT = '1f0e8a0e-8a52-4a4e-9b4e-2d6f1d1c2a11';
const CHARGE = '2a2b3c4d-5e6f-4a1b-8c2d-3e4f5a6b7c8d';
const PAYOUT = '3b4f6a1c-0d3e-4f5a-9b8c-7d6e5f4a3b2c';

function transaction(id: string, type: TransactionRow['type']): TransactionRow {
  return {
    id,
    type,
    payerId: null,
    payeeId: null,
    eventId: EVENT,
    giftId: null,
    amount: '6000',
    feeAmount: '600',
    taxAmount: '0',
    refundedAmount: '0',
    currency: 'GBP',
    stream: 'commission_venue_booking',
    surface: 'system',
    region: 'GB',
    planId: null,
    provider: 'stripe',
    providerRef: null,
    status: 'succeeded',
    parentTransactionId: null,
    feeScheduleId: null,
    partnerId: null,
    brandId: null,
    createdAt: AT,
    updatedAt: AT,
  } as unknown as TransactionRow;
}

const DISPUTE = {
  id: '4c5d6e7f-8a9b-4c0d-9e1f-2a3b4c5d6e7f',
  transactionId: CHARGE,
  stripeDisputeId: 'dp_1',
  amount: '3000',
  currency: 'GBP',
  reason: 'fraudulent',
  status: 'needs_response',
  evidenceDueAt: null,
  createdAt: AT,
  updatedAt: AT,
} as unknown as DisputeRow;

function repository<T>(rows: readonly T[]) {
  const calls: unknown[] = [];
  return {
    calls,
    findAndCount: async (options: unknown) => {
      calls.push(options);
      return [rows, rows.length] as const;
    },
    find: async (options: unknown) => {
      calls.push(options);
      return rows;
    },
  };
}

describe('AdminLedgerController', () => {
  it('pages ledger rows of the asked type in the console’s wire shape', async () => {
    const transactions = repository([transaction(PAYOUT, 'payout')]);
    const controller = new AdminLedgerController(
      transactions as never,
      repository<DisputeRow>([]) as never,
    );
    const page = await controller.list({ type: 'payout', status: 'succeeded', limit: 10 });

    expect(AdminTransactionListSchema.parse(page)).toEqual(page);
    expect(page.items[0]).toMatchObject({ amount: 6000, feeAmount: 600, type: 'payout' });
    expect(transactions.calls[0]).toMatchObject({
      where: { type: 'payout', status: 'succeeded' },
      order: { createdAt: 'DESC' },
      take: 10,
      skip: 0,
    });
  });

  it('names the charge each dispute was raised against, without a read per row', async () => {
    const transactions = repository([transaction(CHARGE, 'settlement')]);
    const controller = new AdminLedgerController(
      transactions as never,
      repository([DISPUTE]) as never,
    );
    const page = await controller.listDisputes({});

    expect(AdminDisputeListSchema.parse(page)).toEqual(page);
    expect(page.items[0]).toMatchObject({
      transactionType: 'settlement',
      eventId: EVENT,
      giftId: null,
      amount: 3000,
    });
    // One batch read of the charges, after the page of disputes.
    expect(transactions.calls).toHaveLength(1);
  });
});
