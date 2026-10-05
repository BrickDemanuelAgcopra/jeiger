/**
 * `partner.payment.updated` — how the partners module hears that a statement
 * payment settled (P106b · `MON-3`; ADR-163 §3). Published by the
 * `payment_intent.*` webhook for `partner_statement` rows: ids, the status and
 * the statement id the partners module put on the intent — `ApiPaymentAnnouncer`'s
 * arrangement, and a separate class for its reason: each announces a name its
 * own consumer agreed to.
 *
 * Best-effort, like every commerce announcement: a publish that fails is
 * logged, and the billing run's reconciliation re-reads every pending charge
 * through `PARTNER_BILLING.statusOf`. That, not this, is the guarantee.
 */

import { Injectable, Logger } from '@nestjs/common';
import type { Transaction, TransactionStatus } from '@jeiger/contracts';

import { EventBusPublisher } from '../../../infra/event-bus/event-bus.publisher.js';
import { PARTNER_STATEMENT_TRANSACTION_TYPE } from './partner-billing.service.js';

@Injectable()
export class PartnerPaymentAnnouncer {
  private readonly logger = new Logger(PartnerPaymentAnnouncer.name);

  constructor(private readonly events: EventBusPublisher) {}

  /** @param reference the intent's `jeiger_partner_statement`, which `PartnerBillingService` set. */
  async announce(
    row: Transaction,
    status: TransactionStatus,
    reference: string | null,
  ): Promise<void> {
    if (row.type !== PARTNER_STATEMENT_TRANSACTION_TYPE || reference === null) return;
    try {
      await this.events.publish({
        name: 'partner.payment.updated',
        actor: { type: 'system' },
        subject: { type: 'transaction', id: row.id },
        payload: { transactionId: row.id, status, reference },
      });
    } catch (error) {
      this.logger.warn(
        `partner.payment.updated for ${row.id} was not published: ${error instanceof Error ? error.message : String(error)}`,
      );
    }
  }
}
