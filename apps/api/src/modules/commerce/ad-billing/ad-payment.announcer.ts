/**
 * `ad.payment.updated` — how the ads module hears that an advertising payment
 * settled (P79; ADR-087 §4). Published by the `payment_intent.*` webhook for
 * `ad_spend` and `boost` rows. Ids and the status only; the reference is the
 * invoice or campaign id the ads module put on the row.
 *
 * Best-effort, like every commerce announcement: a publish that fails is
 * logged, and the ads module's own sweep re-reads what it is waiting for.
 */

import { Injectable, Logger } from '@nestjs/common';
import type { Transaction, TransactionStatus } from '@jeiger/contracts';

import { EventBusPublisher } from '../../../infra/event-bus/event-bus.publisher.js';

export const AD_PAYMENT_TYPES: readonly Transaction['type'][] = ['ad_spend', 'boost'];

@Injectable()
export class AdPaymentAnnouncer {
  private readonly logger = new Logger(AdPaymentAnnouncer.name);

  constructor(private readonly events: EventBusPublisher) {}

  /**
   * @param reference the intent's `jeiger_ad_reference`, which `AdBillingService`
   * set and Stripe signed back — the ledger row's metadata is not part of its
   * read shape.
   */
  async announce(
    row: Transaction,
    status: TransactionStatus,
    reference: string | null,
  ): Promise<void> {
    if (!AD_PAYMENT_TYPES.includes(row.type) || reference === null) return;
    try {
      await this.events.publish({
        name: 'ad.payment.updated',
        actor: { type: 'system' },
        subject: { type: 'transaction', id: row.id },
        payload: { transactionId: row.id, type: row.type, status, reference },
      });
    } catch (error) {
      this.logger.warn(
        `ad.payment.updated for ${row.id} was not published: ${error instanceof Error ? error.message : String(error)}`,
      );
    }
  }
}
