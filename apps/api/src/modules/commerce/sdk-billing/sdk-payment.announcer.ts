/**
 * `sdk.payment.updated` — how SDK licensing hears that a bill payment settled
 * (TASK-107d · `MON-4`; ADR-173 §3). Published by the `payment_intent.*`
 * webhook for `sdk_licence` rows: ids, the status and the bill id SDK
 * licensing put on the intent — `DataLicencePaymentAnnouncer`'s arrangement,
 * and a separate class for its reason: each announces a name its own consumer
 * agreed to.
 *
 * Best-effort, like every commerce announcement: a publish that fails is
 * logged, and the billing run's reconciliation re-reads every pending charge
 * through `SDK_BILLING.statusOf`. That, not this, is the guarantee.
 */

import { Injectable, Logger } from '@nestjs/common';
import type { Transaction, TransactionStatus } from '@jeiger/contracts';

import { EventBusPublisher } from '../../../infra/event-bus/event-bus.publisher.js';
import { SDK_LICENCE_TRANSACTION_TYPE } from './sdk-billing.service.js';

@Injectable()
export class SdkPaymentAnnouncer {
  private readonly logger = new Logger(SdkPaymentAnnouncer.name);

  constructor(private readonly events: EventBusPublisher) {}

  /** @param reference the intent's `jeiger_sdk_invoice`, which `SdkBillingService` set. */
  async announce(
    row: Transaction,
    status: TransactionStatus,
    reference: string | null,
  ): Promise<void> {
    if (row.type !== SDK_LICENCE_TRANSACTION_TYPE || reference === null) return;
    try {
      await this.events.publish({
        name: 'sdk.payment.updated',
        actor: { type: 'system' },
        subject: { type: 'transaction', id: row.id },
        payload: { transactionId: row.id, status, reference },
      });
    } catch (error) {
      this.logger.warn(
        `sdk.payment.updated for ${row.id} was not published: ${error instanceof Error ? error.message : String(error)}`,
      );
    }
  }
}
