/**
 * `TICKET_BILLING` — how `modules/rsvp` refunds a ticket order through Stripe
 * (PRD §12 q1033; ADR-154). P86b recorded a `pending` reversal nothing ever
 * sent to Stripe; this port is `RefundService`, which asks Stripe first.
 */

import { describe, expect, it } from 'vitest';

import { LedgerReversalTooLargeError } from '../../../src/modules/commerce/ledger/ledger.port.js';
import { RefundRejectedError } from '../../../src/modules/commerce/refunds/refund.service.js';
import { TicketBillingRejectedError } from '../../../src/modules/commerce/tickets/ticket-billing.port.js';
import { TicketBillingService } from '../../../src/modules/commerce/tickets/ticket-billing.service.js';

const REQUEST = {
  transactionId: 'tx-ticket',
  amount: 5_500,
  actorId: 'organizer',
  surface: 'dashboard' as const,
  orderId: 'order-1',
};

function ticketBilling(refund?: (input: unknown) => Promise<unknown>) {
  const calls: unknown[] = [];
  const service = new TicketBillingService({
    refund:
      refund ??
      (async (input: unknown) => {
        calls.push(input);
        return { id: 'refund-tx', amount: (input as { amount: number }).amount };
      }),
  } as never);
  return { service, calls };
}

describe('TicketBillingService.refund', () => {
  it('refunds through RefundService, outside the self-service window, once per amount', async () => {
    const { service, calls } = ticketBilling();
    await expect(service.refund(REQUEST)).resolves.toEqual({
      refundTransactionId: 'refund-tx',
      amount: 5_500,
    });
    expect(calls).toEqual([
      {
        transactionId: 'tx-ticket',
        actorId: 'organizer',
        amount: 5_500,
        reason: 'requested_by_customer',
        surface: 'dashboard',
        enforceWindow: false,
        idempotencyKey: 'ticket-refund:tx-ticket:5500',
        metadata: { ticket_order_id: 'order-1' },
      },
    ]);
  });

  it.each([
    ['not_configured', 'not_configured'],
    ['not_refundable', 'not_refundable'],
    ['too_large', 'not_refundable'],
    ['not_found', 'not_refundable'],
  ] as const)('narrows RefundService’s %s to %s', async (reason, narrowed) => {
    const { service } = ticketBilling(async () => {
      throw new RefundRejectedError(reason, 'no');
    });
    const refused = service.refund(REQUEST);
    await expect(refused).rejects.toBeInstanceOf(TicketBillingRejectedError);
    await expect(refused).rejects.toMatchObject({ reason: narrowed });
  });

  it('answers a simultaneous second press as not refundable, not a 500', async () => {
    const { service } = ticketBilling(async () => {
      throw new LedgerReversalTooLargeError('tx-ticket', 5_500, 0);
    });
    await expect(service.refund(REQUEST)).rejects.toMatchObject({ reason: 'not_refundable' });
  });

  it('lets anything else through', async () => {
    const { service } = ticketBilling(async () => {
      throw new Error('stripe down');
    });
    await expect(service.refund(REQUEST)).rejects.toThrow('stripe down');
  });
});
