/**
 * `api.payment.updated` — commerce settled a payment for an API invoice (P91b).
 *
 * `ApiInvoiceService.settled` is idempotent on the invoice, so a redelivery, or a
 * synchronous answer followed by the webhook, moves it once. It **rethrows**: a
 * dropped success is money that arrived for an application still refused with
 * 402 (the P61 rule for an effect that would otherwise be lost). The billing
 * run's reconciliation reads the ledger anyway, so a message that never comes
 * costs an hour, not the invoice.
 */

import { Injectable, Logger } from '@nestjs/common';
import type { DomainEventEnvelope, TransactionStatus } from '@jeiger/contracts';

import { OnDomainEvent } from '../../../../infra/event-bus/on-domain-event.decorator.js';
import { ApiInvoiceService } from './api-invoice.service.js';

interface PaymentPayload {
  readonly transactionId?: unknown;
  readonly status?: unknown;
  readonly reference?: unknown;
}

@Injectable()
export class ApiPaymentListener {
  private readonly logger = new Logger(ApiPaymentListener.name);

  constructor(private readonly invoices: ApiInvoiceService) {}

  @OnDomainEvent('api.payment.updated')
  async onPayment(envelope: DomainEventEnvelope): Promise<void> {
    const payload = (envelope.payload ?? {}) as PaymentPayload;
    if (
      typeof payload.transactionId !== 'string' ||
      typeof payload.reference !== 'string' ||
      typeof payload.status !== 'string'
    ) {
      this.logger.error(`api.payment.updated ${envelope.id} is malformed; ignored`);
      return;
    }
    await this.invoices.settled(
      payload.reference,
      payload.status as TransactionStatus,
      payload.transactionId,
    );
  }
}
