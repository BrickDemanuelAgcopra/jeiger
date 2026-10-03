/**
 * `TICKET_BILLING`'s implementation (PRD §12 q1033; ADR-154). See the port for
 * the contract: `RefundService` with no window, `DuesBillingService.refund`'s
 * arrangement.
 */

import { Injectable } from '@nestjs/common';

import { LedgerReversalTooLargeError } from '../ledger/ledger.port.js';
import { RefundRejectedError, RefundService } from '../refunds/refund.service.js';
import {
  TicketBillingRejectedError,
  type TicketBillingPort,
  type TicketRefundOutcome,
  type TicketRefundRequest,
} from './ticket-billing.port.js';

@Injectable()
export class TicketBillingService implements TicketBillingPort {
  constructor(private readonly refunds: RefundService) {}

  async refund(request: TicketRefundRequest): Promise<TicketRefundOutcome> {
    try {
      const reversal = await this.refunds.refund({
        transactionId: request.transactionId,
        actorId: request.actorId,
        amount: request.amount,
        reason: 'requested_by_customer',
        surface: request.surface,
        enforceWindow: false,
        idempotencyKey: `ticket-refund:${request.transactionId}:${request.amount}`,
        metadata: { ticket_order_id: request.orderId },
      });
      return { refundTransactionId: reversal.id, amount: reversal.amount };
    } catch (error) {
      if (error instanceof RefundRejectedError) {
        throw new TicketBillingRejectedError(
          error.reason === 'not_configured' ? 'not_configured' : 'not_refundable',
          error.message,
        );
      }
      // Two presses at once: Stripe's idempotency key answers the second with
      // the first's refund, and the ledger refuses to record it twice.
      if (error instanceof LedgerReversalTooLargeError) {
        throw new TicketBillingRejectedError('not_refundable', 'That order is already refunded.');
      }
      throw error;
    }
  }
}
