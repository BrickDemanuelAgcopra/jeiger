/**
 * `TicketPayoutService` and a debt the organizer owes (TASK-340 · `MON-6`).
 *
 * Two additions to the payout, and nothing else about it: what the organizer
 * still owes for an earlier lost charge is held back from the transfer, decided
 * once per event; and once the transfer has gone, the orders it paid are said
 * to the recovery. Neither may fail a payout.
 */

import { describe, expect, it, vi } from 'vitest';

import type { PayeeRecoveriesPort } from '../../../src/modules/commerce/recoveries/payee-recoveries.port.js';
import { TicketPayoutService } from '../../../src/modules/rsvp/tickets/ticket-payout.service.js';

const EVENT = 'eeeeeeee-0000-4000-8000-00000000e001';
const ORGANIZER = 'aaaaaaaa-0000-4000-8000-00000000e001';
const NOW = new Date('2026-10-05T12:00:00.000Z');
const DUE = new Date('2026-10-04T12:00:00.000Z');
const LINES = [
  { chargeTransactionId: 'cccccccc-0000-4000-8000-00000000e001', paidMinor: 3_000 },
  { chargeTransactionId: 'cccccccc-0000-4000-8000-00000000e002', paidMinor: 2_000 },
];

function harness(owed: number, options: { linesThrow?: boolean } = {}) {
  const row = {
    eventId: EVENT,
    organizerUserId: ORGANIZER,
    currency: 'GBP',
    status: 'none',
    amountMinor: null,
    transactionId: null,
    paidOutAt: null,
    failureReason: null,
    payoutDueAt: DUE,
  };
  const patches: Record<string, unknown>[] = [];
  const store = {
    transaction: vi.fn(async (work: (m: unknown) => Promise<unknown>) => work({})),
    findPayout: vi.fn(async () => row),
    findPayoutForUpdate: vi.fn(async () => row),
    patchPayout: vi.fn(async (_m: unknown, _id: string, patch: Record<string, unknown>) => {
      patches.push(patch);
    }),
    proceedsFor: vi.fn(async () => ({ proceeds: 5_000, currency: 'GBP' })),
    proceedsLinesFor: vi.fn(async () => {
      if (options.linesThrow === true) throw new Error('the orders could not be read');
      return LINES;
    }),
    ordersFor: vi.fn(async () => [{ status: 'paid' }]),
  };
  const events = {
    factsFor: vi.fn(async () => ({ eventId: EVENT, organizerUserId: ORGANIZER })),
  };
  const payouts = {
    payableAccount: vi.fn(async () => ({
      ownerType: 'user' as const,
      ownerId: ORGANIZER,
      stripeAccountId: 'acct_1',
      country: 'GB',
      defaultCurrency: 'GBP',
    })),
  };
  const ledger = {
    record: vi.fn(async () => ({ id: 'tx-1' })),
    advance: vi.fn(async () => undefined),
  };
  const stripe = { createTransfer: vi.fn(async () => ({ id: 'tr_1' })) };
  const notifier = { ticketPayoutSent: vi.fn(async () => undefined) };
  const recoveries = {
    deductFor: vi.fn(async () => owed),
    recordPaid: vi.fn(async () => true),
    chargeReturned: vi.fn(async () => 0),
  } satisfies PayeeRecoveriesPort;
  const service = new TicketPayoutService(
    store as never,
    { schedulePayout: vi.fn(async () => undefined) } as never,
    events as never,
    payouts as never,
    ledger as never,
    stripe as never,
    { get: vi.fn(async () => 48) } as never,
    notifier as never,
    recoveries,
  );
  return { service, store, ledger, stripe, recoveries, patches };
}

describe('TicketPayoutService with a debt owed back', () => {
  it('sends the proceeds whole when nothing is owed, and says which orders it paid', async () => {
    const h = harness(0);
    expect(await h.service.execute(EVENT, NOW)).toBe(true);
    // Asked once, for the event: a retry records a new ledger row, the event stays.
    expect(h.recoveries.deductFor).toHaveBeenCalledWith(ORGANIZER, 'GBP', 5_000, EVENT);
    expect(h.stripe.createTransfer).toHaveBeenCalledWith(
      expect.objectContaining({ amount: 5_000, idempotencyKey: `ticket-payout:${EVENT}` }),
    );
    expect(h.ledger.advance).toHaveBeenCalledWith('tx-1', 'succeeded', 'tr_1');
    expect(h.recoveries.recordPaid).toHaveBeenCalledWith('tx-1', LINES);
  });

  it('holds back what is owed and transfers the rest under the same key', async () => {
    const h = harness(1_200);
    expect(await h.service.execute(EVENT, NOW)).toBe(true);
    expect(h.stripe.createTransfer).toHaveBeenCalledWith(
      expect.objectContaining({ amount: 3_800, idempotencyKey: `ticket-payout:${EVENT}` }),
    );
    // The ledger row and the organizer's page still say what the event earned.
    expect(h.ledger.record).toHaveBeenCalledWith(expect.objectContaining({ amount: 5_000 }));
    expect(h.patches.at(-1)).toEqual({ status: 'paid', paidOutAt: NOW, failureReason: null });
  });

  it('transfers nothing when the debt takes all of it, and the payout is still paid', async () => {
    const h = harness(9_000);
    expect(await h.service.execute(EVENT, NOW)).toBe(true);
    expect(h.stripe.createTransfer).not.toHaveBeenCalled();
    expect(h.ledger.advance).toHaveBeenCalledWith('tx-1', 'succeeded');
    expect(h.patches.at(-1)).toEqual({ status: 'paid', paidOutAt: NOW, failureReason: null });
  });

  it('is still paid when its orders cannot be listed: the payout is simply not traced', async () => {
    const h = harness(0, { linesThrow: true });
    expect(await h.service.execute(EVENT, NOW)).toBe(true);
    expect(h.recoveries.recordPaid).not.toHaveBeenCalled();
    expect(h.patches.at(-1)).toEqual({ status: 'paid', paidOutAt: NOW, failureReason: null });
  });
});
