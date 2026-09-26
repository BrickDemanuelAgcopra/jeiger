/**
 * `api.payment.updated` — how the public API module hears that an invoice
 * payment settled (P91b · `MON-3`; ADR-119 §3). Published by the
 * `payment_intent.*` webhook for `api_overage` rows. Ids, the status and the
 * invoice id the public API module put on the intent — `AdPaymentAnnouncer`'s
 * arrangement, and a separate class for `TicketPaymentAnnouncer`'s reason: each
 * announces a name its own consumer agreed to.
 *
 * Best-effort, like every commerce announcement: a publish that fails is
 * logged, and the billing run's reconciliation re-reads every pending charge
 * through `API_BILLING.statusOf`. That, not this, is the guarantee.
 */

import { Injectable, Logger } from '@nestjs/common';
import type { Transaction, TransactionStatus } from '@jeiger/contracts';

import { EventBusPublisher } from '../../../infra/event-bus/event-bus.publisher.js';
import { API_INVOICE_TRANSACTION_TYPE } from './api-billing.service.js';

@Injectable()
export class ApiPaymentAnnouncer {
  private readonly logger = new Logger(ApiPaymentAnnouncer.name);

  constructor(private readonly events: EventBusPublisher) {}

  /** @param reference the intent's `jeiger_api_invoice`, which `ApiBillingService` set. */
  async announce(
    row: Transaction,
    status: TransactionStatus,
    reference: string | null,
  ): Promise<void> {
    if (row.type !== API_INVOICE_TRANSACTION_TYPE || reference === null) return;
    try {
      await this.events.publish({
        name: 'api.payment.updated',
        actor: { type: 'system' },
        subject: { type: 'transaction', id: row.id },
        payload: { transactionId: row.id, status, reference },
      });
    } catch (error) {
      this.logger.warn(
        `api.payment.updated for ${row.id} was not published: ${error instanceof Error ? error.message : String(error)}`,
      );
    }
  }
}
