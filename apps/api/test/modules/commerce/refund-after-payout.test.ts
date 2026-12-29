/**
 * A refund after the payee was paid (TASK-340 · `MON-6`, PRD §12 q1523).
 *
 * `RefundService` tells the recovery that a charge was returned only when a
 * settled refund has given back the whole of it: the payee is then owed
 * nothing for the charge, exactly as after a lost dispute. A part refund, and
 * a refund the provider has not settled, say nothing — how a part divides
 * between the payee and JEIGER is no document's rule.
 */

import { describe, expect, it, vi } from 'vitest';

import { RefundService } from '../../../src/modules/commerce/refunds/refund.service.js';

function harness(parts: {
  readonly refundedAlready?: number;
  readonly refundAmount: number;
  readonly refundStatus?: string;
}) {
  const chargeReturned = vi.fn(async () => 1);
  const service = new RefundService(
    {
      recordReversal: async (input: Record<string, unknown>) => ({ id: 'tx_refund', ...input }),
    } as never,
    {
      findById: async () => ({
        id: 'tx_1',
        amount: 1000,
        refundedAmount: parts.refundedAlready ?? 0,
        status: (parts.refundedAlready ?? 0) > 0 ? 'partially_refunded' : 'succeeded',
        provider: 'stripe',
        providerRef: 'pi_1',
        createdAt: '2026-06-10T00:00:00.000Z',
      }),
    } as never,
    { get: async () => 14 } as never,
    { record: async () => undefined } as never,
    {
      isConfigured: () => true,
      refund: async () => ({
        id: 're_1',
        amount: parts.refundAmount,
        currency: 'GBP',
        status: parts.refundStatus ?? 'succeeded',
      }),
    } as never,
    { chargeReturned } as never,
  );
  const refund = (amount: number) =>
    service.refund({
      transactionId: 'tx_1',
      actorId: null,
      amount,
      surface: 'system',
      enforceWindow: false,
    });
  return { refund, chargeReturned };
}

describe('a refund and the payee who was already paid', () => {
  it('says the charge was returned when a settled refund gives back all of it', async () => {
    const h = harness({ refundAmount: 1000 });
    await h.refund(1000);
    expect(h.chargeReturned).toHaveBeenCalledTimes(1);
    expect(h.chargeReturned).toHaveBeenCalledWith('tx_1');
  });

  it('says so when a later part refund completes the whole', async () => {
    const h = harness({ refundedAlready: 600, refundAmount: 400 });
    await h.refund(400);
    expect(h.chargeReturned).toHaveBeenCalledWith('tx_1');
  });

  it('says nothing for a part refund', async () => {
    const h = harness({ refundAmount: 400 });
    await h.refund(400);
    expect(h.chargeReturned).not.toHaveBeenCalled();
  });

  it('says nothing while the provider has not settled the refund', async () => {
    const h = harness({ refundAmount: 1000, refundStatus: 'pending' });
    await h.refund(1000);
    expect(h.chargeReturned).not.toHaveBeenCalled();
  });
});
