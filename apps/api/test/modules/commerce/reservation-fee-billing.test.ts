/**
 * `ReservationFeeBillingService`: the venue's share and a debt it owes, and
 * giving a fee back (TASK-330 · `RST-8`; TASK-340 · `MON-6`).
 *
 * Two additions to the payout and nothing else about it: what the venue still
 * owes for an earlier lost or refunded charge is held back from the transfer,
 * and once the transfer has gone the payout says which charge it paid. With
 * nothing owed it sends exactly what it sent before. The refund is
 * `RefundService`'s, asked for the whole charge.
 */

import { describe, expect, it, vi } from 'vitest';

import { LedgerReversalTooLargeError } from '../../../src/modules/commerce/ledger/ledger.port.js';
import type { PayeeRecoveriesPort } from '../../../src/modules/commerce/recoveries/payee-recoveries.port.js';
import { RefundRejectedError } from '../../../src/modules/commerce/refunds/refund.service.js';
import type { ReservationFeePayoutRequest } from '../../../src/modules/commerce/reservation-fees/reservation-fee-billing.port.js';
import { ReservationFeeBillingService } from '../../../src/modules/commerce/reservation-fees/reservation-fee-billing.service.js';

const BUSINESS = '11111111-1111-4111-8111-111111111111';
const RESERVATION = '22222222-2222-4222-8222-222222222222';
const HOST = '55555555-5555-4555-8555-555555555555';
const DECISION = '77777777-7777-4777-8777-777777777777';
const CHARGE_TX = '88888888-8888-4888-8888-888888888888';

const REQUEST: ReservationFeePayoutRequest = {
  chargeId: DECISION,
  chargeTransactionId: CHARGE_TX,
  reservationId: RESERVATION,
  businessId: BUSINESS,
  amount: 2_500,
  feeAmount: 250,
  feeScheduleId: null,
  currency: 'GBP',
  region: 'GB',
  payoutTransactionId: null,
};

function harness(
  options: {
    owed?: number;
    /** The charge's ledger status, read before and after the transfer. */
    chargeStatus?: string | string[];
    recoveries?: boolean;
    refund?: () => Promise<{ id: string; amount: number }>;
  } = {},
) {
  const statuses = [options.chargeStatus ?? 'succeeded'].flat();
  let reads = 0;
  const ledger = {
    record: vi.fn(async (_entry: Record<string, unknown>) => ({ id: 'tx-payout' })),
    advance: vi.fn(async () => undefined),
    findById: vi.fn(async (id: string) => {
      if (id !== CHARGE_TX) return null;
      const status = statuses[Math.min(reads, statuses.length - 1)];
      reads += 1;
      return { id, type: 'reservation_fee', status };
    }),
  };
  const stripe = {
    isConfigured: () => true,
    createTransfer: vi.fn(async (_args: Record<string, unknown>) => ({ id: 'tr_1' })),
  };
  const accounts = {
    payableAccount: vi.fn(async () => ({
      ownerType: 'business' as const,
      ownerId: BUSINESS,
      stripeAccountId: 'acct_1',
      country: 'GB',
      defaultCurrency: 'GBP',
    })),
  };
  const refunds = {
    refund: vi.fn(
      async (_args: Record<string, unknown>) =>
        (await options.refund?.()) ?? { id: 'tx-refund', amount: 2_500 },
    ),
  };
  const recoveries = {
    deductFor: vi.fn(async () => options.owed ?? 0),
    recordPaid: vi.fn(async () => true),
    chargeReturned: vi.fn(async () => 1),
  } satisfies PayeeRecoveriesPort;
  const service =
    options.recoveries === false
      ? new ReservationFeeBillingService(
          {} as never,
          ledger as never,
          stripe as never,
          accounts as never,
          refunds as never,
        )
      : new ReservationFeeBillingService(
          {} as never,
          ledger as never,
          stripe as never,
          accounts as never,
          refunds as never,
          recoveries,
        );
  return { service, ledger, stripe, refunds, recoveries };
}

describe('paying the venue its share', () => {
  it('sends the amount less the platform’s share when nothing is owed, and says which charge it paid', async () => {
    const h = harness();
    expect(await h.service.payOut(REQUEST)).toEqual({
      payoutTransactionId: 'tx-payout',
      paid: true,
    });
    expect(h.recoveries.deductFor).toHaveBeenCalledWith(BUSINESS, 'GBP', 2_250, 'tx-payout');
    expect(h.stripe.createTransfer).toHaveBeenCalledWith(
      expect.objectContaining({
        destination: 'acct_1',
        amount: 2_250,
        currency: 'GBP',
        idempotencyKey: `reservation-fee-payout:${DECISION}`,
      }),
    );
    expect(h.ledger.advance).toHaveBeenCalledWith('tx-payout', 'succeeded', 'tr_1');
    expect(h.recoveries.recordPaid).toHaveBeenCalledWith('tx-payout', [
      { chargeTransactionId: CHARGE_TX, paidMinor: 2_250 },
    ]);
    expect(h.recoveries.chargeReturned).not.toHaveBeenCalled();
  });

  it('sends the same with no recovery port at all, as a hand-built service has none', async () => {
    const h = harness({ recoveries: false });
    expect(await h.service.payOut(REQUEST)).toMatchObject({ paid: true });
    expect(h.stripe.createTransfer).toHaveBeenCalledWith(
      expect.objectContaining({ amount: 2_250 }),
    );
  });

  it('holds back what the venue owes and transfers the rest under the same key', async () => {
    const h = harness({ owed: 1_000 });
    expect(await h.service.payOut(REQUEST)).toMatchObject({ paid: true });
    expect(h.stripe.createTransfer).toHaveBeenCalledWith(
      expect.objectContaining({
        amount: 1_250,
        idempotencyKey: `reservation-fee-payout:${DECISION}`,
      }),
    );
    // The ledger row still says what the fee was and what the platform kept.
    expect(h.ledger.record).toHaveBeenCalledWith(
      expect.objectContaining({ amount: 2_500, feeAmount: 250 }),
    );
    // The line is the venue's whole share: what it was credited, whatever was held back.
    expect(h.recoveries.recordPaid).toHaveBeenCalledWith('tx-payout', [
      { chargeTransactionId: CHARGE_TX, paidMinor: 2_250 },
    ]);
  });

  it('transfers nothing when the debt takes all of it, and the payout is still paid', async () => {
    const h = harness({ owed: 9_000 });
    expect(await h.service.payOut(REQUEST)).toEqual({
      payoutTransactionId: 'tx-payout',
      paid: true,
    });
    expect(h.stripe.createTransfer).not.toHaveBeenCalled();
    expect(h.ledger.advance).toHaveBeenCalledWith('tx-payout', 'succeeded');
  });

  it('reuses the payout’s row on a retry, and asks about the debt under that row', async () => {
    const h = harness();
    await h.service.payOut({ ...REQUEST, payoutTransactionId: 'tx-earlier' });
    expect(h.ledger.record).not.toHaveBeenCalled();
    expect(h.recoveries.deductFor).toHaveBeenCalledWith(BUSINESS, 'GBP', 2_250, 'tx-earlier');
  });

  it('says nothing about a payout whose request names no charge row', async () => {
    const h = harness();
    expect(await h.service.payOut({ ...REQUEST, chargeTransactionId: null })).toMatchObject({
      paid: true,
    });
    expect(h.stripe.createTransfer).toHaveBeenCalledWith(
      expect.objectContaining({ amount: 2_250 }),
    );
    expect(h.recoveries.recordPaid).not.toHaveBeenCalled();
  });

  it('pays nobody for a charge the guest was already given back', async () => {
    const h = harness({ chargeStatus: 'refunded' });
    expect(await h.service.payOut(REQUEST)).toEqual({ payoutTransactionId: null, paid: false });
    expect(h.ledger.record).not.toHaveBeenCalled();
    expect(h.stripe.createTransfer).not.toHaveBeenCalled();
  });

  it('tells the recovery about a refund that landed while the transfer was being made', async () => {
    const h = harness({ chargeStatus: ['succeeded', 'refunded'] });
    expect(await h.service.payOut(REQUEST)).toMatchObject({ paid: true });
    expect(h.recoveries.chargeReturned).toHaveBeenCalledWith(CHARGE_TX);
  });
});

describe('giving a fee back', () => {
  const ASK = {
    transactionId: CHARGE_TX,
    actorId: HOST,
    reservationId: RESERVATION,
    chargeId: DECISION,
    idempotencyKey: 'reservation-fee-refund:r1',
  };

  it('asks the finance desk’s refund for the whole charge, with no window', async () => {
    const h = harness();
    expect(await h.service.refund(ASK)).toEqual({
      status: 'refunded',
      refundTransactionId: 'tx-refund',
    });
    const sent = h.refunds.refund.mock.calls[0]?.[0] ?? {};
    expect(sent).toEqual({
      transactionId: CHARGE_TX,
      actorId: HOST,
      reason: 'requested_by_customer',
      surface: 'dashboard',
      enforceWindow: false,
      idempotencyKey: 'reservation-fee-refund:r1',
      metadata: { reservation_id: RESERVATION, reservation_fee_charge_id: DECISION },
    });
    // No amount: what is left of the charge, which is all of it. Never a part (q1523).
    expect('amount' in sent).toBe(false);
  });

  it('answers a refusal as an outcome, by its reason', async () => {
    const unconfigured = harness({
      refund: async () => {
        throw new RefundRejectedError('not_configured', 'This deployment cannot issue refunds.');
      },
    });
    expect(await unconfigured.service.refund(ASK)).toEqual({
      status: 'failed',
      code: 'not_configured',
    });
    const disputed = harness({
      chargeStatus: 'disputed',
      refund: async () => {
        throw new RefundRejectedError('not_refundable', 'A disputed transaction cannot be.');
      },
    });
    expect(await disputed.service.refund(ASK)).toEqual({
      status: 'failed',
      code: 'not_refundable',
    });
  });

  it('reads money that had already gone back as refunded, not as a failure', async () => {
    const twice = harness({
      refund: async () => {
        throw new LedgerReversalTooLargeError(CHARGE_TX, 2_500, 0);
      },
    });
    expect(await twice.service.refund(ASK)).toEqual({
      status: 'refunded',
      refundTransactionId: null,
    });
    const elsewhere = harness({
      chargeStatus: 'refunded',
      refund: async () => {
        throw new RefundRejectedError('not_refundable', 'A refunded transaction cannot be.');
      },
    });
    expect(await elsewhere.service.refund(ASK)).toEqual({
      status: 'refunded',
      refundTransactionId: null,
    });
  });

  it('lets a fault nobody named through, so the same key can be asked again', async () => {
    const h = harness({
      refund: async () => {
        throw new Error('socket hang up');
      },
    });
    await expect(h.service.refund(ASK)).rejects.toThrow('socket hang up');
  });
});
