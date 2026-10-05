/**
 * `partner.payment.updated` — commerce settled a payment for a partner
 * statement (TASK-106b).
 *
 * `PartnerStatementsService.settled` is idempotent on the statement, so a
 * redelivery, or a synchronous answer followed by the webhook, moves it once.
 * It **rethrows**: a dropped success is money that arrived for a member still
 * shown as past due (the P61 rule for an effect that would otherwise be lost).
 * The billing run's reconciliation reads the ledger anyway, so a message that
 * never comes costs an hour, not the statement.
 */

import { Injectable, Logger } from '@nestjs/common';
import type { DomainEventEnvelope, TransactionStatus } from '@jeiger/contracts';

import { OnDomainEvent } from '../../../../infra/event-bus/on-domain-event.decorator.js';
import { PartnerStatementsService } from './partner-statements.service.js';

interface PaymentPayload {
  readonly transactionId?: unknown;
  readonly status?: unknown;
  readonly reference?: unknown;
}

@Injectable()
export class PartnerPaymentListener {
  private readonly logger = new Logger(PartnerPaymentListener.name);

  constructor(private readonly statements: PartnerStatementsService) {}

  @OnDomainEvent('partner.payment.updated')
  async onPayment(envelope: DomainEventEnvelope): Promise<void> {
    const payload = (envelope.payload ?? {}) as PaymentPayload;
    if (
      typeof payload.transactionId !== 'string' ||
      typeof payload.reference !== 'string' ||
      typeof payload.status !== 'string'
    ) {
      this.logger.error(`partner.payment.updated ${envelope.id} is malformed; ignored`);
      return;
    }
    await this.statements.settled(
      payload.reference,
      payload.status as TransactionStatus,
      payload.transactionId,
    );
  }
}
