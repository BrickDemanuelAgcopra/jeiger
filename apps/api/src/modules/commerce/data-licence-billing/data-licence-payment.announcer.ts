/**
 * `data_licence.payment.updated` — how data licensing hears that an invoice
 * payment settled (TASK-106j · `MON-3`; ADR-168 §3). Published by the
 * `payment_intent.*` webhook for `data_licence` rows: ids, the status and the
 * invoice id data licensing put on the intent — `PartnerPaymentAnnouncer`'s
 * arrangement, and a separate class for its reason: each announces a name its
 * own consumer agreed to.
 *
 * Best-effort, like every commerce announcement: a publish that fails is
 * logged, and the billing run's reconciliation re-reads every pending charge
 * through `DATA_LICENCE_BILLING.statusOf`. That, not this, is the guarantee.
 */

import { Injectable, Logger } from '@nestjs/common';
import type { Transaction, TransactionStatus } from '@jeiger/contracts';

import { EventBusPublisher } from '../../../infra/event-bus/event-bus.publisher.js';
import { DATA_LICENCE_TRANSACTION_TYPE } from './data-licence-billing.service.js';

@Injectable()
export class DataLicencePaymentAnnouncer {
  private readonly logger = new Logger(DataLicencePaymentAnnouncer.name);

  constructor(private readonly events: EventBusPublisher) {}

  /** @param reference the intent's `jeiger_data_licence_invoice`, which `DataLicenceBillingService` set. */
  async announce(
    row: Transaction,
    status: TransactionStatus,
    reference: string | null,
  ): Promise<void> {
    if (row.type !== DATA_LICENCE_TRANSACTION_TYPE || reference === null) return;
    try {
      await this.events.publish({
        name: 'data_licence.payment.updated',
        actor: { type: 'system' },
        subject: { type: 'transaction', id: row.id },
        payload: { transactionId: row.id, status, reference },
      });
    } catch (error) {
      this.logger.warn(
        `data_licence.payment.updated for ${row.id} was not published: ${error instanceof Error ? error.message : String(error)}`,
      );
    }
  }
}
